{{-- Alerta silenciosa del botón de pánico. Igual patrón que emails/cobranza:
     el HTML llega ya armado desde PanicButton::mailHtml y acá solo se vuelca. --}}
<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><title>Alerta</title></head>
<body style="margin:0;padding:0;background:#f6f7f9;">
{!! $html !!}
</body>
</html>
