# Yamazumi · Guía para el agente de código

## Objetivo

Convertí el prototipo de Yamazumi en una implementación abierta que permita a un equipo responder tres preguntas. ¿Cuánto cuesta un cambio que llega y permanece? ¿Cuánto trabajo se descarta? ¿Dónde se acumulan tiempo y gasto? La unidad de análisis es el sistema de entrega. Evitá rankings individuales.

**Requisito de entrega** — Un repositorio público con todo el código publicable, el método, la instalación, el contrato de variables y la documentación completa. El sitio técnico tiene que acompañar a la landing y permitir pasar de leer el método a obtener el primer reporte. Esta maqueta todavía carece de servidor y URL pública. Confirmá con el titular la organización, la licencia del código y el destino de publicación antes de hacer público el proyecto.

## 1. Arranque del frontend entregado

Abrí Yamazumi-Dashboard.html directamente. Alternativamente, descomprimí Yamazumi-Frontend.zip y ejecutá desde la raíz, con Node.js 22 o posterior, sin instalar paquetes.

```sh
node build.cjs
node test-ui.cjs
```

Abrí Yamazumi.html. La demo es determinista, con corte al 20 de diciembre de 2026. Las selecciones del panel «Fuentes y calendario» son ilustrativas, se mantienen hasta recargar y nunca solicitan claves. La importación local sí cambia el conjunto de datos. La exportación guarda el resumen del filtro. «Imprimir» usa el diálogo del navegador.

| Archivo de trabajo | Responsabilidad |
|---|---|
| landing.src, main.js, art.js | Portada, calculadora y transformación interactiva del grabado |
| dashboard.part, dashboard.css, dashboard.js | Reportes, controles, panel lateral, estilos adaptativos e impresión |
| profile.js, series.cjs, engine.cjs | Gráfico, intervalos y reglas locales de la demo |
| docs.part | Contenido técnico, ejemplo de CSV y configuración propuesta |
| assets/ | Montaña, firma, fuentes con sus licencias y ejemplo PDF |
| build.cjs | Ensambla una versión HTML autocontenida |

Editá las fuentes y recompilá. Conservá el HTML autónomo como demo pública aun cuando exista el servicio.

## 2. Mapa del sitio y recorrido

| Maqueta | Ruta de producción sugerida | Comportamiento |
|---|---|---|
| Inicio | / | Navegación a método, calculadora, reportes y documentación. Permitir explorar sin cuenta. |
| #reportes | /demo y /app/reportes | Separar el ejemplo del espacio privado. Preservar fecha, filtro de repositorio y frecuencia al navegar. |
| Fuentes y calendario | /app/configuracion | Elegir fuentes, ver cobertura, probar sincronización y previsualizar el calendario. Permitir pausar o revocar. |
| #docs | /docs | Guía técnica pública con versión, buscador al crecer, instalación local y para equipos. |
| #docs-install y #docs-env | /docs/instalacion y /docs/variables | Requisitos, comandos copiados del repositorio, referencias y diagnóstico. |
| #docs-data | /docs/primer-reporte | Descargar un ejemplo mínimo, importarlo, validar los totales y explicar errores. |
| #docs-repo | /docs/repositorio | Enlace canónico a GitHub, versión estable, licencia, guía para contribuir e incidencias. |

En producción, permitir pasar de la demo a «Conectar mi equipo». Mostrar la organización, el alcance solicitado, los repositorios seleccionados y el último dato recibido por fuente. Actualizar el estado solo después de confirmar la conexión. Para cada origen contemplar sin configurar, autorizando, sincronizando, al día, incompleto y acceso revocado. Conservar el último reporte válido si falla un conector y marcar su fecha.

## 3. Sitio técnico y repositorio público

Mantené una sola fuente de verdad en Markdown versionado dentro del repositorio. Compilá /docs desde esos archivos en cada release. Publicá también instrucciones para instalar una versión determinada sin depender del sitio. Mostrá el enlace «GitHub» en la cabecera y el pie cuando se conozca la URL verificada. Incluí «Editar esta página» y «Reportar un problema» en cada artículo.

El repositorio público debe contener al menos lo siguiente.

- README.md con propósito, captura, inicio rápido, requisitos, compatibilidad, ejemplo y enlaces al método y al sitio.
- LICENSE acordada, NOTICE con atribuciones y alcance de derechos de marca, CONTRIBUTING.md, SECURITY.md y CHANGELOG.md. Verificá los permisos de redistribución del grabado, las tipografías y las marcas antes de publicar.
- Aplicación web, servicio, programador, migraciones y conectores. Incluir archivos de dependencias bloqueadas, Dockerfile, compose.yaml, .env.example sin secretos y ejemplos sintéticos.
- docs/ con instalación, variables, metodología, conectores, permisos, reportes, API, privacidad, solución de problemas, actualización, copias de respaldo y desinstalación. Agregar esquema JSON, OpenAPI, pruebas de referencia y procedimiento de versionado de métricas.
- CI que reconstruya la demo y la guía, pruebe enlaces, valide el ejemplo y ejecute la instalación documentada en un entorno limpio. Excluir configuraciones privadas, informes internos, datos de clientes y credenciales de los artefactos públicos.

### Instalación futura para equipos

Propuesta para que el agente implemente y pruebe. Estos comandos requieren el futuro repositorio y los manifiestos de servidor. Reemplazar la URL y la versión por valores verificados antes de habilitar el bloque de copia en la guía oficial.

```sh
git clone --branch <version-estable> <url-publica-confirmada> yamazumi
cd yamazumi
cp .env.example .env
# Configurar el entorno local antes de iniciar.
docker compose up -d
docker compose ps
```

Documentá el puerto real, la URL local, una comprobación de salud, el primer ingreso, la creación del espacio y la forma de cargar la muestra. Incluí cómo interpretar errores de migración, permisos y falta de eventos. Probá el apagado con `docker compose down` y documentá qué volúmenes persisten. Verificá por separado una actualización que conserve los datos.

### Variables propuestas para el servidor

Generá .env.example y la tabla del sitio desde un mismo esquema. Validá tipos al inicio y explicá cada error sin mostrar valores confidenciales. Ninguna de estas variables activa servicios en la maqueta.

| Variable | Valor inicial o ejemplo | Condición |
|---|---|---|
| YZ_MODE | demo | demo o team. Rechazar la mezcla de datos reales y sintéticos. |
| YZ_TIMEZONE | America/Argentina/Buenos_Aires | Zona IANA del espacio de trabajo. |
| YZ_SCHEDULES | semana,catorce,mes,trimestre,anio | Lista de frecuencias habilitadas. dos es opcional. |
| YZ_REPORT_TIME | 09:00 | Hora local del día posterior al corte. |
| YZ_RETENTION_DAYS | 30 | Entero positivo. Ventana de observación de la entrega. |
| YZ_REPOS | ejemplo/core,ejemplo/web | Requerida al habilitar ingesta por repositorio. |
| YZ_SOURCES | github,actions,otel | Orígenes autorizados en team. Agregar codex,claude,devlake al habilitar cada adaptador. |
| YZ_DATABASE_URL_FILE | ruta privada | Requerida en team. Archivo con el destino de la base. |
| YZ_GITHUB_AUTH_FILE | ruta privada | Solo con GitHub o Actions. Autorización administrada en servidor. |

Extensiones condicionales. Definí YZ_OTLP_ENDPOINT para telemetría, YZ_DEVLAKE_URL para datos históricos y YZ_GRAFANA_URL para enlazar la vista de Grafana. Para exportaciones locales de consumo, proponé YZ_CODEX_USAGE_DIR y YZ_CLAUDE_USAGE_DIR con el esquema que efectivamente se valide. Documentá credenciales por proveedor mediante referencias privadas del servidor. Evitá incluirlas en el cliente. Si se permite guardar configuraciones por espacio, explicá su precedencia frente a los valores iniciales del entorno.

## 4. Conexiones y trazabilidad

| Servicio propuesto | Qué pedir o mostrar | Regla de integración |
|---|---|---|
| GitHub | PR, repositorio, revisión, estado, fechas y commits | Identificar cambios por espacio, repositorio e identificador estable. |
| GitHub Actions | Espera, ejecución, reintentos y resultado | Correlacionar ejecuciones con el commit y el PR. Separar tiempo en cola de cómputo. |
| Codex y Claude Code | Consumo, modelo, tokens, costo y sesión si están disponibles | Confirmar el mecanismo soportado por cada proveedor. Registrar tarifa y procedencia. |
| OpenTelemetry | Trazas de operación, coordinación y verificación | Usar identificadores de correlación. Evitar capturar código o prompts por defecto. |
| Apache DevLake | Historial del ciclo de entrega | Conciliar eventos solapados con GitHub y Actions antes de sumarlos. |
| Grafana | Vista opcional sobre métricas agregadas | Usarlo como destino visual. Evitar reingerir el gasto ya calculado. |

Diseñá una primera sincronización histórica con progreso y un cursor por fuente para las siguientes. Reconciliá eventos tardíos y repetidos por identificador. Un evento de gasto puede llegar por proveedor y por traza. Contabilizalo una sola vez. Mostrá por separado gasto sin atribuir y porcentaje de cobertura. No completes costos desconocidos con cero.

Como convención inicial, asigná el cambio al día de integración o cierre sin integrar, en la zona del equipo. Mantené el gasto de PR abiertos en trabajo en curso hasta su resolución. Proponé una regla comprobable para reversiones y cambios parciales antes de cerrar el yield. Si falta evidencia de vigencia, mantené el estado pendiente. Documentá decisiones y excepciones.

## 5. Contrato mínimo y cálculos reproducibles

La demo admite una lista JSON o CSV UTF-8 plano con estas columnas. Importes en USD, punto decimal y hasta seis decimales. Fecha local. Una fila por cambio, con par repo e id único. Tokens enteros, duraciones y costos no negativos.

```csv
id,fecha,repo,directo,coordinacion,tokens,minutos,estado
pr-1,2025-10-02,core,5,1,22000,40,vigente
pr-2,2025-10-03,core,3,1,18000,20,descartado
```

El estado puede ser vigente, descartado o pendiente. Para el servicio real agregá el espacio, la fecha de observación, procedencia, cobertura y versión de la regla. La duración propuesta va desde la apertura hasta la resolución. Mostrá los tiempos de CI en el desglose.

| Métrica | Cálculo |
|---|---|
| Gasto | Suma del costo directo y la coordinación de todos los cambios de la cohorte, incluidos los descartados. |
| Intensidad | Gasto directo dividido por producidos. |
| Overhead | Gasto total dividido por gasto directo. Expresado como factor multiplicativo. |
| Yield | Vigentes al terminar la observación divididos por producidos. |
| Latencia | Mediana de los minutos individuales de resolución. |
| Throughput | Cambios vigentes del período. Para comparar períodos desiguales indicar también la tasa por día. |
| Costo por cambio entregado | Gasto total dividido por vigentes. Equivale a overhead × intensidad ÷ yield cuando los denominadores están definidos. |

Calculá con precisión completa y redondeá al mostrar. Agregá desde los registros individuales. Evitá promediar porcentajes, medianas o costos unitarios de semanas. Un denominador nulo deja la razón sin definir. Si hay pendientes, retené el yield y el costo por entrega. Mostrá totales, avance de la observación y fecha estimada de cierre. Con cero entregas y observación completa, indicá «Sin entregas». Distinguí «Sin datos» de gasto cero confirmado.

## 6. Calendario y generación automática

| Frecuencia | Corte local | Agrupación del gráfico |
|---|---|---|
| semana | Lunes a domingo | Día |
| catorce | Bloques consecutivos de 14 días desde el lunes 05/01/2026, con ancla configurable en producción | Día |
| dos | Lunes a miércoles y jueves a domingo | Día |
| mes | Mes calendario | Día |
| trimestre | Enero, abril, julio y octubre como inicios | Bloques de siete días desde el inicio, último parcial si corresponde |
| anio | Enero a diciembre | Mes |

1. Convertí los límites locales a intervalos con inicio incluido y fin excluido. Conservá el instante de corte. Al cambiar la frecuencia preservá la fecha elegida.
2. Al día siguiente del corte generá un informe preliminar a la hora configurada. Mostrá producidos, tokens, costos, cobertura y pendientes. El equipo puede trabajar con esa información mientras espera la observación.
3. Recalculá al recibir datos tardíos y al vencer la ventana. Guardá un cierre versionado y trazable. Evitá duplicados ante reintentos por espacio, alcance, frecuencia, inicio y versión.
4. Compará solo períodos cerrados equivalentes con base anterior positiva. «Último cierre» debe llevar al último período completo del filtro activo.
5. Generá HTML, CSV y PDF desde la misma instantánea. La primera entrega se consulta en el sitio. Habilitá notificaciones externas únicamente si se configuraron destinatarios y permisos.

API sugerida por espacio bajo `/api/v1/workspaces/{id}`. Separá lectura de conexiones, programación, consulta de reportes y exportaciones. La respuesta del reporte debe contener rango, corte, versión, cobertura, estado, totales, serie temporal y referencia al período anterior. Validá acceso en cada operación.

## 7. Diseño y control de calidad

- Usá el manual v3.1, páginas 23 a 26. Fondo marfil #FAF9F4, tinta #151B46, acento #ED4824 y texto secundario #535974. Shippori Mincho para titulares y cifras, M PLUS 1p para controles. Reservá la monoespaciada para ejemplos técnicos.
- La montaña de portada se transforma automáticamente en bloques al abrir el sitio, sin clic ni hover. El bloque bermellón pasa a la etapa de mayor duración. Excluí el paisaje de los reportes, su configuración y las exportaciones. Graficá el gasto con barras planas desde cero y destacá el máximo en bermellón.
- Entrada de 1,35 s, pausa de 850 ms y transformación automática de 1,15 s, una vez por carga. Con movimiento reducido, mostrar el gráfico final directamente. Usar un dibujo de la serie de 880 ms y panel lateral de 420 ms. Respetá movimiento reducido y mantené el logo quieto. Ofrecé tabla, teclado, foco visible y texto equivalente.
- Probá la navegación directa a cada página, vuelta atrás, controles táctiles, impresión, contraste, teclado y anchos de 360, 768 y 1440 px en navegadores reales. Verificá calendarios a través de años bisiestos, meses incompletos y cambios de zona.
- Fixture de dos filas de octubre de 2025. Esperar USD 10,00 por entrega, 50 % de yield, 40.000 tokens, 30 minutos de mediana y una entrega. Demo de octubre de 2026. Esperar 143 producidos, 116 vigentes, USD 806,01 totales y USD 6,95 por entrega.
- Antes de anunciar la versión pública, pedile a otra persona que llegue desde la portada hasta su primer reporte partiendo de un clon limpio, solo con la documentación publicada. Registrá la URL de la versión probada y quitá los avisos de propuesta solo en funciones verificadas.
