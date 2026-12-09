-- Secrets chiffrés en attente de lecture. Le texte chiffré est opaque : la clé n'est jamais stockée.
CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  expires_at INTEGER NOT NULL -- millisecondes depuis l'epoch
);

CREATE INDEX IF NOT EXISTS secrets_expires_at ON secrets (expires_at);
