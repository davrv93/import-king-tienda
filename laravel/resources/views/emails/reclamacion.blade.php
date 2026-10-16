{{-- Copia del Libro de Reclamaciones (consumidor y dueño) y aviso de respuesta.
     Igual patrón que emails/cobranza: el HTML llega ya armado desde
     ComplaintBook::mailHtml / responseMailHtml y acá solo se vuelca. --}}
<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><title>Libro de Reclamaciones</title></head>
<body style="margin:0;padding:0;background:#f6f7f9;">
{!! $html !!}
</body>
</html>
