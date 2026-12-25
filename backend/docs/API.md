# Cura API reference — Departments

Base URL: `http://localhost:3000/api`

Every request needs a bearer token:

```
Authorization: Bearer <jwt>
```

## Error shape

Every failure returns the same JSON, so a client never has to guess:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "field": "name", "message": "name must be at least 2 characters" }]
  }
}
```

`details` is present only on validation errors.

| Code | Status | When |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | The body, query or `:id` failed its schema |
| `NOT_FOUND` | 404 | No such department, or no such route |
| `CONFLICT` | 409 | Name already taken, or the department still has doctors |
| `INTERNAL_ERROR` | 500 | Anything unexpected. The real error is logged, not returned |

Auth failures come from the auth middleware: `401` with no token or a bad one, `403` when the role is not allowed.

## Endpoints

| Method | Path | Role | Success |
| --- | --- | --- | --- |
| GET | `/departments` | any logged-in | 200 |
| GET | `/departments?search=card` | any logged-in | 200 |
| GET | `/departments/:id` | any logged-in | 200 |
| POST | `/departments` | ADMIN | 201 |
| PATCH | `/departments/:id` | ADMIN | 200 |
| DELETE | `/departments/:id` | ADMIN | 204 |

### GET /departments

Sorted by name. Each row carries how many doctors are in it.

```json
{
  "departments": [
    { "id": 1, "name": "Cardiology", "description": "Heart", "createdAt": "...", "doctorCount": 3 }
  ]
}
```

`?search=` matches part of the name, ignoring case.

### GET /departments/:id

Returns the department with its doctors.

```json
{
  "department": {
    "id": 1,
    "name": "Cardiology",
    "description": "Heart",
    "createdAt": "...",
    "Doctors": [{ "id": 10, "specialization": "Cardiologist", "isAvailable": true }]
  }
}
```

404 if there is no department with that id.

### POST /departments

```json
{ "name": "Orthopedics", "description": "Bones and joints" }
```

| Field | Rules |
| --- | --- |
| `name` | required, trimmed, 2 to 60 characters, must be unique |
| `description` | optional, trimmed, at most 300 characters |

Returns 201 with the created department. 409 if the name is taken.

### PATCH /departments/:id

Partial update. Send only the fields you want changed; at least one is required.

```json
{ "description": "Brain and nerves" }
```

Returns 200 with the updated department. 404 if it does not exist, 409 if the new name is taken.

### DELETE /departments/:id

Returns 204 with an empty body. 404 if it does not exist. 409 if doctors or tokens still reference it — delete or move those first.

## Design notes

- **Validation runs before the handler.** Zod schemas live in `src/schemas/`, applied by `src/middleware/validate.js`. Handlers receive parsed, trimmed values and never see raw input.
- **One error path.** Routes throw `ApiError` (`src/lib/errors.js`). Express 5 forwards rejected promises from async handlers to `src/middleware/errorHandler.js` on its own, so routes carry no `try/catch`.
- **Database errors are translated, not leaked.** Prisma's `P2002`, `P2003` and `P2025` become 409, 409 and 404. Anything else is logged and returned as a generic 500, so internal details never reach the client.

## Running the checks

```bash
cd backend
npm install
npm test
```

`npm test` runs `tests/departments.harness.js`, which exercises the real router, auth, role checks and validation against an in-memory stand-in for Prisma. It needs no database and checks 28 behaviours: status codes, the error shape, trimming, role rules and the Prisma error mapping.
