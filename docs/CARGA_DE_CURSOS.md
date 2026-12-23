# Carga de cursos en la agenda del sitio

La sección **Próximos Eventos** muestra las filas de la tabla `public.courses` de Supabase. Para publicar un curso se agrega una fila; no hace falta cambiar código ni volver a desplegar.

El asistente del chat también responde las preguntas sobre cursos con estas filas.

## Cómo agregar un curso

1. En el panel de Supabase, abre **Table Editor → courses**.
2. Pulsa **Insert → Insert row** y completa los campos.
3. Guarda y recarga el sitio.

## Campos

| Campo | Obligatorio | Qué escribir |
|---|---|---|
| `title` | Sí | Nombre del curso. No puede repetirse, ni cambiando mayúsculas. |
| `status` | Sí | `active` para publicarlo; `paused` para ocultarlo. |
| `start_date` | No | Fecha y hora de inicio, con `-04`. |
| `end_date` | No | Fecha y hora de fin, con `-04`. No puede ser anterior al inicio. |
| `location` | No | Lugar. Si queda vacío, no se muestra. |
| `description` | No | Texto de la tarjeta. |
| `image_url` | No | Ver [Imagen](#imagen). |
| `capacity` | No | Por ahora no limita las inscripciones ni se muestra. |

`id`, `created_at` y `updated_at` se dejan como están.

## Fechas

Escribe siempre la hora de Venezuela con `-04` al final: `2027-01-08 09:00-04`.

> Sin `-04`, la hora se toma como UTC y el sitio la muestra cuatro horas antes.

Sin ninguna fecha, la tarjeta dice «Fecha por confirmar».

## Cuándo se cierran las inscripciones

- Al llegar `end_date`.
- Si no hay `end_date`, al llegar `start_date`.
- Sin ninguna de las dos, el curso sigue abierto.

Incluye la hora: una fecha sin hora cuenta como la medianoche UTC, es decir, las 8:00 p. m. del día anterior en Venezuela.

Al cerrarse, la tarjeta cambia sola y en lugar del botón muestra: «Este curso ya finalizó. Mantente pendiente de nuestras próximas actualizaciones.»

## Nueva edición de un curso

Crea **otra fila con un título distinto**, por ejemplo `Taller de Braille (2027)`. Las inscripciones se identifican por correo y título: si se reutiliza el título, quien se inscribió antes no puede volver a hacerlo.

## Ocultar un curso

Cambia `status` a `paused`. Los cursos finalizados con `active` siguen visibles, al final del carrusel.

## Imagen

`image_url` admite:

- una dirección que empiece por `https://`, o
- una ruta del propio sitio, como `/eventos/curso-braille.webp` (el archivo debe estar en `frontend/public/eventos/`, lo que sí requiere un despliegue).

Si queda vacío o la imagen no carga, se usa una imagen genérica.

## Ejemplo en SQL

```sql
insert into public.courses (title, status, start_date, end_date, location, description)
values (
  'Taller de Encuadernación (2027)',
  'active',
  '2027-01-08 09:00-04',
  '2027-02-05 12:00-04',
  'Biblioteca Pública Central Estadal Simón Bolívar',
  'Aprende a encuadernar y restaurar libros.'
);
```
