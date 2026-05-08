# PACE Intake Forms (Postgres Ready)

This project includes a browser UI and a Node.js backend for injury intake workflows.

## Features
- Employee submissions for:
  - Injury Report
  - Decline to Treat
- HR can:
  - view/search/filter records
  - update status (`New`, `In Review`, `Needs Employee Input`, `Completed`)
  - edit fields and save updates
  - add HR notes

## Storage modes
- Production: PostgreSQL (set `DATABASE_URL`)
- Local fallback: file storage at `data/forms.json` (if `DATABASE_URL` is not set)

## Requirements
- Node.js 18+

## Run locally
1. Install dependencies:
   ```bash
   npm install
   ```
2. Start server:
   ```bash
   npm start
   ```
3. Open:
   - `http://localhost:3000`

## Environment variables
- `PORT` (optional, default `3000`)
- `DATABASE_URL` (optional; if present uses Postgres)
- `DATABASE_SSL` (optional; set `true` if your provider requires SSL)

## API endpoints
- `GET /api/health`
- `GET /api/forms`
- `GET /api/forms/:id`
- `POST /api/forms`
- `PUT /api/forms/:id`
- `DELETE /api/forms/:id`

## Deploy to Render (recommended)
1. Push this folder to a GitHub repo.
2. In Render, create a **PostgreSQL** database.
3. Create a **Web Service** from your GitHub repo.
4. Use settings:
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Environment: `Node`
5. Add environment variables in the web service:
   - `DATABASE_URL` = value from Render Postgres
   - `DATABASE_SSL` = `false` (Render internal DB URL usually does not need SSL)
6. Deploy.
7. Open `<your-render-url>/api/health` and confirm `"storage":"postgres"`.

## Notes
- Database table is auto-created on startup (`forms`).
- For production data safety, use managed Postgres backups.
