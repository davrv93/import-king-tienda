# PHP 8.3: Laravel 12 exige ^8.2. La version de aqui tiene que cuadrar con
# `config.platform.php` de composer.json, o el lock se resuelve contra una PHP
# que no es la que corre y la imagen arranca con paquetes que no le valen.
FROM php:8.3-fpm-bookworm

# FIX: "Hash Sum mismatch" en mirrors de Debian (deb.debian.org) — ocurre
# cuando el CDN sirve un .deb cacheado desincronizado del índice de
# paquetes, especialmente frecuente en arquitectura arm64 (Apple Silicon).
# No es un problema de la lista de paquetes ni del Dockerfile en sí: es un
# fallo transitorio de red/CDN. La solución es hacer que apt reintente con
# backoff y, si aun así falla, forzar un `update` limpio antes de
# reintentar la instalación completa una vez más.
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && echo 'Acquire::http::Pipeline-Depth "0";' >> /etc/apt/apt.conf.d/80-retries \
 && echo 'Acquire::http::No-Cache "true";' >> /etc/apt/apt.conf.d/80-retries \
 && echo 'Acquire::BrokenProxy "true";' >> /etc/apt/apt.conf.d/80-retries

RUN ( apt-get update \
      && apt-get install -y --no-install-recommends \
           bash ca-certificates curl unzip git \
           libpq-dev libzip-dev zip \
           libpng-dev libjpeg62-turbo-dev libfreetype6-dev \
           libonig-dev \
           libxml2-dev \
           python3 python3-pip python3-venv \
           nginx supervisor postgresql-client \
    ) || ( \
      echo "Primer intento de apt-get falló (probable mirror desincronizado). Reintentando con índice limpio..." \
      && rm -rf /var/lib/apt/lists/* \
      && apt-get clean \
      && apt-get update \
      && apt-get install -y --no-install-recommends --fix-missing \
           bash ca-certificates curl unzip git \
           libpq-dev libzip-dev zip \
           libpng-dev libjpeg62-turbo-dev libfreetype6-dev \
           libonig-dev \
           libxml2-dev \
           python3 python3-pip python3-venv \
           nginx supervisor postgresql-client \
    ) \
 && rm -rf /var/lib/apt/lists/*

RUN docker-php-ext-configure gd --with-freetype --with-jpeg \
 && docker-php-ext-install -j$(nproc) \
      pdo pdo_pgsql pgsql zip gd mbstring bcmath pcntl opcache soap

# phpredis — cache en Redis (CACHE_DRIVER=redis en el compose). Sin esta
# extensión, config/database.php (client=phpredis) no puede conectar y el
# store redis de config/cache.php fallaría. Se compila desde pecl en build.
RUN pecl install redis \
 && docker-php-ext-enable redis

RUN python3 -m venv /opt/duckdb-venv \
 && /opt/duckdb-venv/bin/pip install --upgrade pip setuptools wheel --quiet \
 && /opt/duckdb-venv/bin/pip install --only-binary=:all: duckdb --quiet

ENV PYTHON_BIN=/opt/duckdb-venv/bin/python3

COPY --from=composer:2.7 /usr/bin/composer /usr/bin/composer

RUN echo "upload_max_filesize=600M" >> /usr/local/etc/php/conf.d/custom.ini \
 && echo "post_max_size=600M"       >> /usr/local/etc/php/conf.d/custom.ini \
 && echo "memory_limit=1024M"       >> /usr/local/etc/php/conf.d/custom.ini \
 && echo "max_execution_time=300"  >> /usr/local/etc/php/conf.d/custom.ini \
 && echo "max_input_time=300"      >> /usr/local/etc/php/conf.d/custom.ini

# ── OPcache ──────────────────────────────────────────────────────────────
# OJO: OPcache YA venía activo (es el default de PHP 8.1 y se verificó en
# local y en prod el 22/08/2026: enable=On, 128 MB, 10000 archivos). Este
# .ini NO lo enciende: corrige el único valor que la medición mostró corto.
# El detalle de qué se ajusta y qué se deja como está va en el propio archivo.
COPY docker/opcache.ini /usr/local/etc/php/conf.d/opcache.ini

# FIX: certificados .pfx/.p12 de SUNAT (emitidos hace años) suelen usar
# cifrado PBE legado (RC2-40-CBC / SHA1 MAC) para el PKCS12. OpenSSL 3.0
# desactivó ese algoritmo por defecto (solo activa el proveedor "default"),
# así que openssl_pkcs12_read() falla con "mac verify failure" SIN IMPORTAR
# si la contraseña es correcta. Se activa también el proveedor "legacy" en
# el openssl.cnf del sistema para que PHP (y greenter/xmlseclibs) puedan
# volver a abrir estos certificados antiguos.
RUN sed -i 's/^# providers = provider_sect/providers = provider_sect/' /etc/ssl/openssl.cnf \
 && printf '\n[provider_sect]\ndefault = default_sect\nlegacy = legacy_sect\n\n[default_sect]\nactivate = 1\n\n[legacy_sect]\nactivate = 1\n' >> /etc/ssl/openssl.cnf

RUN rm -f /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf 2>/dev/null || true
COPY docker/nginx-backend.conf /etc/nginx/conf.d/default.conf
COPY docker/supervisord.conf /etc/supervisor/conf.d/supervisord.conf

WORKDIR /var/www/html

# Copiar el proyecto para que `docker build` deje una imagen utilizable por sí
# sola. En docker-compose el volumen `./laravel:/var/www/html` seguirá
# prevaleciendo en runtime, pero esta copia permite que la imagen ya tenga
# autoload y dependencias cuando se ejecute fuera de compose o cuando el
# volumen venga vacío/rotísimo.
COPY . /var/www/html

# El `|| true` de antes se quito a proposito. Tragarse el fallo de
# `composer install` deja la imagen con el vendor/ de la capa anterior —o sin
# vendor— y el error no aparece hasta que una peticion revienta en produccion
# con un class-not-found. Es mejor que reviente el build, que no cobra a nadie.
RUN if [ -f composer.json ]; then \
      composer install --no-dev --optimize-autoloader --no-interaction; \
    fi

EXPOSE 8000

ENTRYPOINT ["/var/www/html/docker/entrypoint.sh"]
