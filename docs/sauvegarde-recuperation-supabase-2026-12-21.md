# Sauvegarde du modèle de récupération Supabase

Copie du 21 décembre 2026 avant le passage au code par e-mail. Projet de production `app-mdpClave`, modèle [Reset password](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/reset-password).

## Objet d’origine

`Reset your password`

## Source HTML d’origine

```html
<h2>Reset your password</h2>

<p>We received a request to reset your password. Follow the link below to choose a new one.</p>
<p><a href="{{ .ConfirmationURL }}">Reset password</a></p>

<p>If you didn't request this, you can safely ignore this email.</p>
```

## Retour arrière

Après autorisation, ouvrir le modèle indiqué, rétablir l’objet et la source HTML ci-dessus, enregistrer puis recharger la page pour vérifier les deux champs. Cette restauration rétablit les liens pour tout le projet. Les clients Clave qui attendent un code à six chiffres ne pourront alors plus terminer cette récupération.
