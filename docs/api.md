# API routes

Generated from `internal/controllers/apicontract/contract.go`.
Do not edit by hand; run
`go test ./internal/controllers -run TestAPIDocsAreCurrent -update-api-docs`.

| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/session` | public |
| GET | `/v1/checkins/checkouts` | authenticated |
| PATCH | `/v1/checkins/:planning_center_id/checked_out_confirmed` | authenticated |
| GET | `/v1/checkins/manual-checkins` | authenticated |
| POST | `/v1/checkins/manual-checkins` | authenticated |
| PATCH | `/v1/checkins/manual-checkins/:public_id/checked_out` | authenticated |
| PATCH | `/v1/checkins/manual-checkins/:public_id/checked_out_confirmed` | authenticated |
| GET | `/v1/locations` | authenticated |
| POST | `/v1/locations` | admin |
| PATCH | `/v1/locations/:id` | admin |
| GET | `/v1/location_groups` | public |
| POST | `/v1/admin/location_groups` | admin |
| PATCH | `/v1/admin/location_groups/:id` | admin |
| DELETE | `/v1/admin/location_groups/:id` | admin |
| GET | `/v1/events` | authenticated |
| GET | `/v1/events/:id` | authenticated |
| GET | `/v1/admin/events/lookup` | admin |
| POST | `/v1/admin/events` | admin |
| PATCH | `/v1/admin/events/:id` | admin |
| DELETE | `/v1/admin/events/:id` | admin |
| GET | `/v1/admin/events/:eventId/check-windows` | admin |
| POST | `/v1/admin/events/:eventId/check-windows` | admin |
| PUT | `/v1/admin/events/:eventId/check-windows/:windowId` | admin |
| DELETE | `/v1/admin/events/:eventId/check-windows/:windowId` | admin |
| GET | `/v1/admin/metrics` | admin |
| GET | `/v1/admin/metrics/fetch-latency` | admin |
| GET | `/v1/admin/metrics/guest` | admin |
| GET | `/v1/admin/planningcenter/events` | admin |
| GET | `/v1/admin/planningcenter/events/:id/locations` | admin |
