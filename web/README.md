# Yamazumi · Frontend de referencia

Abrí Yamazumi.html en el navegador. Desde la portada elegí **Documentación** o **Ver reportes**. Al abrir la portada, la montaña se transforma sola en un gráfico por etapas. Podés volver al paisaje con el control inferior. El reporte usa barras sin ilustraciones. El reporte incluye **Fuentes y calendario** para simular la selección de servicios y frecuencias.

La maqueta funciona sin conexión y sin dependencias externas. Usa datos ficticios. Los archivos locales que importes se procesan en la pestaña actual.

Para editar, modificá las fuentes y ejecutá los siguientes comandos desde esta carpeta con Node.js 22 o posterior.

```sh
node build.cjs
node test-ui.cjs
```

La primera orden reconstruye el HTML. La segunda comprueba las reglas de cálculo de la interfaz. El archivo ../docs/FRONTEND-HANDOFF.md detalla la propuesta para el servicio, la documentación y el futuro repositorio público. El directorio assets contiene la versión web del grabado y las licencias tipográficas. El original de alta resolución queda fuera del repositorio hasta confirmar sus derechos.
