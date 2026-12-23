-- ─────────────────────────────────────────────────────────────────────────────
-- Contenido público de `public.courses`: la sección de eventos del sitio pasa a
-- leer los cursos de esta tabla en lugar de tenerlos escritos en el código.
--
-- Solo agrega (columnas, restricciones, índice y el curso de Braille) y es
-- idempotente. No modifica filas existentes. RLS sigue activo y sin políticas:
-- solo el backend (service_role) lee la tabla.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.courses add column if not exists description text;
alter table public.courses add column if not exists location    text;
alter table public.courses add column if not exists image_url   text;

-- Imagen: https o una ruta del propio sitio («/…», no «//otro-dominio»).
alter table public.courses drop constraint if exists courses_image_url_check;
alter table public.courses add constraint courses_image_url_check
  check (image_url is null or image_url ~ '^https://' or image_url ~ '^/($|[^/\\])');

alter table public.courses drop constraint if exists courses_dates_check;
alter table public.courses add constraint courses_dates_check
  check (end_date is null or start_date is null or end_date >= start_date);

-- Las inscripciones son únicas por correo + título del curso
-- (`course_registrations.course_name`): una nueva edición necesita otro título.
create unique index if not exists uq_courses_title_normalized
  on public.courses (lower(trim(title)));

insert into public.courses (title, status, start_date, end_date, location, description, image_url)
select
  'Taller Método Braille: El Braille y la comunicación táctil',
  'active',
  '2026-10-13 09:00-04',
  '2026-11-06 12:00-04',
  'Biblioteca Pública Central Estadal Simón Bolívar',
  '12 clases. Aprende el sistema de lectura y escritura táctil para personas con discapacidad visual. Un espacio de inclusión y aprendizaje para todos.',
  '/eventos/curso-braille.webp'
where not exists (
  select 1 from public.courses
  where lower(trim(title)) = lower('Taller Método Braille: El Braille y la comunicación táctil')
);
