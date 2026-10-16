// La pantalla de caja recompuesta se despliega SOLO donde se enciende
// VITE_CAJA_NUEVA. Salió una vez a todas las instancias por error y hubo que
// revertirla (0ddd028) porque boticalima2 vende.
//
// Estas pruebas no comprueban el diseño: comprueban que la puerta sigue ahí y
// que el camino por defecto sigue siendo el de siempre. Es el fallo que no
// avisa — el código compila, los tests de lógica pasan, y la pantalla de una
// botica cambia sola.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { envVal } from '../core/runtimeEnv.js';

const fuente = readFileSync(join(__dirname, '..', 'views', 'CashView.jsx'), 'utf8');

describe('la caja recompuesta está gateada', () => {
  it('sin la variable, la puerta está cerrada', () => {
    // Es el caso de las imágenes que construye GitHub Actions: nadie define
    // VITE_CAJA_NUEVA, así que `envVal` no la encuentra ni en /env.js ni en
    // lo horneado y devuelve ''.
    expect(envVal('VITE_CAJA_NUEVA')).not.toBe('1');
  });

  it('la puerta se lee de envVal, no de una constante a mano', () => {
    expect(fuente).toMatch(/const CAJA_NUEVA = envVal\('VITE_CAJA_NUEVA'\) === '1';/);
  });

  it('la pantalla de siempre sigue montada cuando la puerta está cerrada', () => {
    // El bloque clásico ('cash-clean-grid two-cols') es el que ven las boticas
    // que venden. Si alguien lo borra «porque ya está el nuevo», esto salta.
    expect(fuente).toContain(
      `{mainTab==='caja' && cashTab==='monitor' && !CAJA_NUEVA && !cajaMovilActiva && <div className="cash-clean-grid two-cols">`
    );
  });

  it('la pantalla nueva no se monta sin la puerta', () => {
    expect(fuente).toContain(
      `{mainTab==='caja' && cashTab==='monitor' && CAJA_NUEVA && !cajaMovilActiva && <div className="caja-inicio">`
    );
    // Y ninguna de las dos se monta sin consultar la puerta.
    expect(fuente).not.toMatch(/cashTab==='monitor' && <div className="caja-inicio"/);
  });
});
