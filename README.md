# GMS License Server — persistent storage

## Why
Render’s free disk is **wiped on redeploy**. Use a free Postgres database so activations survive.

## 1) Free Postgres (Neon — recommended)

1. Go to [https://neon.tech](https://neon.tech) → sign up  
2. Create a project → copy the **connection string** (`postgres://...`)

## 2) Render environment variables

In your Render Web Service → **Environment**:

| Key | Value |
|-----|--------|
| `DATABASE_URL` | paste Neon connection string |
| `ADMIN_SECRET` | your secret |
| `LICENSE_SECRET` | `ParziDev-GMS-LICENSE-v1-2026` |

## 3) Redeploy

Push updated `license-server` code (includes `db.mjs`) → Render auto-deploys.

Check:

```bash
curl https://YOUR-SERVICE.onrender.com/health
```

Should show `"storage":"postgres"`.

- `"storage":"json-file"` = no DATABASE_URL (data can be lost on redeploy)
- `"storage":"postgres"` = persistent

## Local test

```bash
npm install
npm start
# uses activations.json without DATABASE_URL
```
