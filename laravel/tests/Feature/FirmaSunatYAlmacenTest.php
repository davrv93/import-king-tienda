<?php

namespace Tests\Feature;

use Aws\S3\S3Client;
use Greenter\Model\Client\Client;
use Greenter\Model\Company\Address;
use Greenter\Model\Company\Company;
use Greenter\Model\Sale\Invoice;
use Greenter\Model\Sale\Legend;
use Greenter\Model\Sale\SaleDetail;
use Greenter\See;
use Greenter\XMLSecLibs\Certificate\X509Certificate;
use Greenter\XMLSecLibs\Certificate\X509ContentType;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Las dos rutas que la subida a Laravel 12 podía romper sin que ninguna otra
 * prueba se enterase, y que hasta ahora sólo se comprobaban a mano abriendo la
 * aplicación:
 *
 *   1. El disco `s3` con Flysystem 3. Al pasar de Flysystem 1 a 3 cambió la
 *      forma de sacar el cliente S3 nativo: la cadena vieja
 *      `getDriver()->getAdapter()->getClient()` ya no existe y revienta.
 *   2. La firma del comprobante con greenter, que empieza leyendo el
 *      certificado del almacén de objetos. Si el punto 1 falla, esto falla
 *      detrás — y lo que se rompe es la facturación electrónica.
 *
 * NO requiere un certificado real: se genera uno autofirmado en la prueba y se
 * borra al terminar. Lo que se comprueba es la mecánica —guardar, leer,
 * convertir PFX a PEM y firmar—, no la validez del certificado ante SUNAT.
 *
 * Se omite sola si no hay almacén de objetos configurado o accesible, porque
 * el resto de la suite corre sin él.
 */
final class FirmaSunatYAlmacenTest extends TestCase
{
    /** Clave de prueba; se borra en tearDown pase lo que pase. */
    private const CLAVE = 'sunat-certs/_pruebas/certificado-de-prueba.pfx';

    private const PASSWORD = 'secreto-de-prueba';

    protected function setUp(): void
    {
        parent::setUp();

        if (! config('filesystems.disks.s3.endpoint')) {
            $this->markTestSkipped('sin AWS_ENDPOINT: no hay almacén de objetos que probar');
        }

        try {
            Storage::disk('s3')->exists('_ping');
        } catch (\Throwable $e) {
            $this->markTestSkipped('el almacén de objetos no responde: '.$e->getMessage());
        }
    }

    protected function tearDown(): void
    {
        try {
            Storage::disk('s3')->delete(self::CLAVE);
        } catch (\Throwable $e) {
            // Si el almacén ya no responde, no hay nada que limpiar.
        }

        parent::tearDown();
    }

    public function test_el_disco_s3_guarda_lee_y_borra(): void
    {
        $contenido = random_bytes(512);

        $this->assertTrue(Storage::disk('s3')->put(self::CLAVE, $contenido));
        $this->assertTrue(Storage::disk('s3')->exists(self::CLAVE));
        $this->assertSame($contenido, Storage::disk('s3')->get(self::CLAVE),
            'lo que devuelve el almacén no es lo que se guardó');
        $this->assertSame(strlen($contenido), Storage::disk('s3')->size(self::CLAVE));

        Storage::disk('s3')->delete(self::CLAVE);
        $this->assertFalse(Storage::disk('s3')->exists(self::CLAVE));
    }

    /**
     * El cliente S3 nativo hace falta para las operaciones que el disco de
     * Laravel no expone (crear el cubo, por ejemplo). Con Flysystem 1 salía
     * del adapter; desde Laravel 9 lo expone el propio disco.
     */
    public function test_el_disco_expone_el_cliente_s3_nativo(): void
    {
        $disco = Storage::disk('s3');

        $this->assertTrue(method_exists($disco, 'getClient'),
            'el disco s3 ya no expone getClient(): MinioBucketHelper no podrá crear cubos');
        $this->assertInstanceOf(S3Client::class, $disco->getClient());
    }

    public function test_firma_un_comprobante_con_el_certificado_del_almacen(): void
    {
        Storage::disk('s3')->put(self::CLAVE, $this->certificadoDePrueba());

        // Mismo camino que SunatGreenletService::loadCertificateForGreenter.
        $bytes = Storage::disk('s3')->get(self::CLAVE);
        $pem = (new X509Certificate($bytes, self::PASSWORD))->export(X509ContentType::PEM);

        $this->assertStringContainsString('BEGIN CERTIFICATE', $pem);

        $see = new See();
        $see->setCertificate($pem);
        $xml = $see->getXmlSigned($this->facturaDePrueba());

        $this->assertIsString($xml);

        // Un XML sin firma también es un XML: lo que importa es que traiga
        // resumen y firma, y que los dos tengan contenido. Un certificado que
        // no sirve deja las etiquetas vacías en vez de fallar.
        $this->assertMatchesRegularExpression('#<ds:DigestValue>.+</ds:DigestValue>#', $xml);
        $this->assertMatchesRegularExpression('#<ds:SignatureValue>.+</ds:SignatureValue>#', $xml);

        $dom = new \DOMDocument();
        $this->assertTrue($dom->loadXML($xml), 'el XML firmado no es XML válido');
    }

    /** Certificado autofirmado, vivo sólo durante la prueba. */
    private function certificadoDePrueba(): string
    {
        $clave = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        $csr = openssl_csr_new(
            ['countryName' => 'PE', 'organizationName' => 'PRUEBA', 'commonName' => 'prueba-firma'],
            $clave,
            ['digest_alg' => 'sha256']
        );
        $x509 = openssl_csr_sign($csr, null, $clave, 1, ['digest_alg' => 'sha256']);

        $pfx = '';
        openssl_pkcs12_export($x509, $pfx, $clave, self::PASSWORD);

        return $pfx;
    }

    private function facturaDePrueba(): Invoice
    {
        $empresa = (new Company())
            ->setRuc('20000000001')
            ->setRazonSocial('BOTICA DE PRUEBA SAC')
            ->setNombreComercial('BOTICA DE PRUEBA')
            ->setAddress((new Address())
                ->setUbigueo('150101')
                ->setDistrito('LIMA')
                ->setProvincia('LIMA')
                ->setDepartamento('LIMA')
                ->setDireccion('AV SIEMPRE VIVA 123'));

        $cliente = (new Client())
            ->setTipoDoc('6')
            ->setNumDoc('20000000002')
            ->setRznSocial('CLIENTE DE PRUEBA SAC');

        $detalle = (new SaleDetail())
            ->setCodProducto('P001')
            ->setUnidad('NIU')
            ->setCantidad(2)
            ->setDescripcion('PARACETAMOL 500MG')
            ->setMtoBaseIgv(100)
            ->setPorcentajeIgv(18)
            ->setIgv(18)
            ->setTipAfeIgv('10')
            ->setTotalImpuestos(18)
            ->setMtoValorVenta(100)
            ->setMtoValorUnitario(50)
            ->setMtoPrecioUnitario(59);

        return (new Invoice())
            ->setUblVersion('2.1')
            ->setTipoOperacion('0101')
            ->setTipoDoc('01')
            ->setSerie('F001')
            ->setCorrelativo('1')
            ->setFechaEmision(new \DateTime())
            ->setTipoMoneda('PEN')
            ->setCompany($empresa)
            ->setClient($cliente)
            ->setMtoOperGravadas(100)
            ->setMtoIGV(18)
            ->setTotalImpuestos(18)
            ->setValorVenta(100)
            ->setSubTotal(118)
            ->setMtoImpVenta(118)
            ->setDetails([$detalle])
            ->setLegends([(new Legend())->setCode('1000')->setValue('SON CIENTO DIECIOCHO CON 00/100 SOLES')]);
    }
}
