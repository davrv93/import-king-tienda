{{-- Resumen de alertas antifraude. Igual patrón que emails/panico: el HTML
     llega ya armado desde FraudWatch::mailHtml y acá solo se vuelca. --}}
<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><title>Alertas</title></head>
<body style="margin:0;padding:0;background:#f6f7f9;">
{!! $html !!}
</body>
</html>
