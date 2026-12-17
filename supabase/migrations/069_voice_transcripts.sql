-- The words of a voice note, written by the speech service after it lands.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS transcript TEXT;
