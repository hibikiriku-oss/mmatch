-- Ensure the private media bucket exists in every environment.
-- Production already has this exact configuration; Preview was missing it.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('hakotohito-media', 'hakotohito-media', false, 1048576, ARRAY['image/webp']::text[])
ON CONFLICT (id) DO NOTHING;
