#!/usr/bin/env bash
# Rama «monitoreo»: registro persistente de la operación, sin datos personales
# (docs/operacion/CONTINUIDAD.md, §1.2). La escriben los workflows de
# disponibilidad, informe, respaldo y restauración.
#
#   rama-monitoreo.sh abrir <carpeta>              trae la rama (o la crea vacía) en <carpeta>
#   rama-monitoreo.sh publicar <carpeta> <mensaje> commit y push, con reintentos
#
# Es una rama huérfana: no comparte historia con main, no tiene código y no
# se despliega (vercel.json con deploymentEnabled: false). Los workflows
# escriben archivos distintos, salvo el monitor, que corre de a uno
# (concurrency): un push rechazado se resuelve trayendo la rama de nuevo y
# volviendo a aplicar el commit propio.
set -euo pipefail
accion="${1:-}"; dir="${2:-}"
[ -n "$accion" ] && [ -n "$dir" ] || { echo "Uso: rama-monitoreo.sh abrir|publicar <carpeta> [mensaje]"; exit 2; }
RAMA="${RAMA_MONITOREO:-monitoreo}"

case "$accion" in
  abrir)
    if git ls-remote --exit-code --heads origin "$RAMA" >/dev/null 2>&1; then
      git fetch -q --depth=20 origin "+refs/heads/$RAMA:refs/remotes/origin/$RAMA"
      git worktree add -q -f -B "$RAMA" "$dir" "origin/$RAMA"
    else
      git worktree add -q -f --detach "$dir"
      cd "$dir"
      git checkout -q --orphan "$RAMA"
      git rm -rq --cached . >/dev/null 2>&1 || true
      find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
      mkdir -p registro datos informes respaldos restauraciones
      echo '{ "git": { "deploymentEnabled": false } }' > vercel.json
      echo '[]' > registro/mantenimientos.json
      echo '[]' > registro/causas.json
      cat > README.md <<'EOF'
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
EOF
    fi
    ;;
  publicar)
    mensaje="${3:-monitoreo: registro}"
    cd "$dir"
    git add -A
    if git diff --cached --quiet; then echo "Sin cambios para registrar."; exit 0; fi
    git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit -q -m "$mensaje [skip ci]"
    propio=$(git rev-parse HEAD)
    for intento in 1 2 3 4 5 6; do
      if git push -q origin "HEAD:refs/heads/$RAMA" 2>/dev/null; then echo "Registrado en la rama $RAMA."; exit 0; fi
      sleep $((intento * 2 + RANDOM % 4))
      git fetch -q --depth=20 origin "+refs/heads/$RAMA:refs/remotes/origin/$RAMA"
      git reset -q --hard "origin/$RAMA"
      git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" cherry-pick "$propio" >/dev/null 2>&1 \
        || { git cherry-pick --abort 2>/dev/null || true; echo "::error title=Rama monitoreo::El registro choca con otro cambio: no se pudo publicar."; exit 1; }
      propio=$(git rev-parse HEAD)
    done
    echo "::error title=Rama monitoreo::No se pudo publicar el registro después de 6 intentos."
    exit 1
    ;;
  *) echo "Acción desconocida: $accion"; exit 2 ;;
esac
