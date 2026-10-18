# syntax=docker/dockerfile:1
#
# Backend Go de Import King: UN binario estático que lee el mismo Postgres que
# el Laravel de la instancia. Sólo sirve /api (lo portado); el resto contesta
# 501 y nginx lo pasa a PHP.
#
# La versión de Go de aquí TIENE que cuadrar con la línea `go` de go.mod
# (lección del pod de pjgfarma: con un go.mod más nuevo que la imagen, el build
# descarga otra toolchain o falla, y govulncheck mide una que no es la que
# corre).

FROM golang:1.27-alpine AS compilacion
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
ENV CGO_ENABLED=0 GOOS=linux
RUN go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /ikgo ./cmd/ikgo

FROM scratch
# Certificados raíz: hoy Garage va por HTTP interno, pero el día que algo hable
# HTTPS sin ellos falla con un error opaco.
COPY --from=compilacion /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=compilacion /ikgo /ikgo
USER 65532:65532
ENV IK_ADDR=:8080
EXPOSE 8080
ENTRYPOINT ["/ikgo"]
