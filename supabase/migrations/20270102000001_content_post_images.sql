-- Optional AI-generated image attachment for content posts.
-- The engine stores a publicly readable Supabase Storage URL here; publishing
-- attaches the image to the Threads post via media_type=IMAGE.
ALTER TABLE engine.content_posts ADD COLUMN IF NOT EXISTS image_url TEXT;
