# korax-estado

Registro público de disponibilidad de los servicios de Korax: cada 5 minutos
se consultan direcciones públicas (pantalla de ingreso, versión publicada y
una respuesta de la API que no requiere credenciales) y cada medición queda en
la rama [`monitoreo`](../../tree/monitoreo): fecha, estado HTTP, tiempo de
respuesta y versión.

- **No contiene datos de clientes** ni código de la aplicación.
- **No da avisos**: los avisos de caída los da el monitor principal.
- El informe mensual de disponibilidad se arma en privado con estas
  mediciones.

Los scripts son copia de los del repositorio privado de Korax
(`scripts/operacion/`). Un cambio se hace allá primero y se copia acá.

© Korax. Todos los derechos reservados.

Estado de las mediciones: pestaña [Actions](../../actions) de este repositorio.
