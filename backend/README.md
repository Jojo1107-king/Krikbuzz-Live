# Krikbuzz Live Backend

## Database Setup

Create `backend/.env` with a local PostgreSQL connection:

```text
DATABASE_URL=postgresql://<username>:<password>@localhost:5432/krikbuzz_live
```

Do not commit `.env` or add real secrets to `.env.example`.

Run migrations:

```powershell
npm run migrate
```

The migration runner creates and updates only its declared objects. It never drops existing database objects.
