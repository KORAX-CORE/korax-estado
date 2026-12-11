# Rama monitoreo

Registro de la operación de Korax, escrito por GitHub Actions. **Sin datos
personales ni de clientes**: fechas, estados HTTP, latencias, versiones,
tamaños y huellas. No tiene código y no se despliega (`vercel.json`).

| Carpeta | Qué guarda | Quién la escribe |
|---|---|---|
| `datos/AAAA-MM/DD.jsonl` | Una línea por instancia y medición (fecha UTC) | workflow `disponibilidad`, cada 5 minutos |
| `estado.json` | Fallas seguidas e issue abierto por instancia | workflow `disponibilidad` |
| `informes/AAAA-MM/` | Informe mensual por instancia (MD y HTML) y resumen interno | workflow `informe-disponibilidad` |
| `respaldos/<base>/` | Manifiesto de cada segunda copia (huellas, tamaños): ancla la huella fuera del almacenamiento | workflow `respaldo-externo` |
| `restauraciones/` | Informe de cada prueba de restauración (RPO y RTO medidos) | workflow `restauracion` |
| `registro/mantenimientos.json` | Mantenimientos notificados (se edita a mano) | responsable de operación |
| `registro/causas.json` | Causa de cada caída (se edita a mano) | responsable del incidente |

Formato y procedimiento: `docs/operacion/CONTINUIDAD.md` en `main`.
