// Package apicontract is the machine-readable list of JSON API routes.
//
// It is deliberately data, not prose. The test in internal/controllers fails
// when a controller registers a route that is absent here, when a route
// disappears, or when its access class changes. docs/api.md is generated from
// this list, so there is exactly one place to update.
package apicontract

// Access is the authentication class a route requires.
type Access int

const (
	// Public routes run without a session.
	Public Access = iota
	// Authenticated routes require a session, but any role is allowed.
	Authenticated
	// Admin routes require a session whose role is "admin".
	Admin
)

func (a Access) String() string {
	switch a {
	case Public:
		return "public"
	case Authenticated:
		return "authenticated"
	case Admin:
		return "admin"
	default:
		return "unknown"
	}
}

// Route is one method/path pair on the JSON API surface.
type Route struct {
	Method string
	Path   string
	Access Access
}

// Routes is the complete JSON API contract. Page routes, static assets, and
// form endpoints such as /login are outside this list.
var Routes = []Route{
	{Method: "GET", Path: "/api/session", Access: Public},

	{Method: "GET", Path: "/v1/checkins/checkouts", Access: Authenticated},
	{Method: "PATCH", Path: "/v1/checkins/:planning_center_id/checked_out_confirmed", Access: Authenticated},

	{Method: "GET", Path: "/v1/checkins/manual-checkins", Access: Authenticated},
	{Method: "POST", Path: "/v1/checkins/manual-checkins", Access: Authenticated},
	{Method: "PATCH", Path: "/v1/checkins/manual-checkins/:public_id/checked_out", Access: Authenticated},
	{Method: "PATCH", Path: "/v1/checkins/manual-checkins/:public_id/checked_out_confirmed", Access: Authenticated},

	{Method: "GET", Path: "/v1/locations", Access: Authenticated},
	{Method: "POST", Path: "/v1/locations", Access: Admin},
	{Method: "PATCH", Path: "/v1/locations/:id", Access: Admin},

	{Method: "GET", Path: "/v1/location_groups", Access: Public},
	{Method: "POST", Path: "/v1/admin/location_groups", Access: Admin},
	{Method: "PATCH", Path: "/v1/admin/location_groups/:id", Access: Admin},
	{Method: "DELETE", Path: "/v1/admin/location_groups/:id", Access: Admin},

	{Method: "GET", Path: "/v1/events", Access: Authenticated},
	{Method: "GET", Path: "/v1/events/:id", Access: Authenticated},
	{Method: "GET", Path: "/v1/admin/events/lookup", Access: Admin},
	{Method: "POST", Path: "/v1/admin/events", Access: Admin},
	{Method: "PATCH", Path: "/v1/admin/events/:id", Access: Admin},
	{Method: "DELETE", Path: "/v1/admin/events/:id", Access: Admin},
	{Method: "GET", Path: "/v1/admin/events/:eventId/check-windows", Access: Admin},
	{Method: "POST", Path: "/v1/admin/events/:eventId/check-windows", Access: Admin},
	{Method: "PUT", Path: "/v1/admin/events/:eventId/check-windows/:windowId", Access: Admin},
	{Method: "DELETE", Path: "/v1/admin/events/:eventId/check-windows/:windowId", Access: Admin},

	{Method: "GET", Path: "/v1/admin/metrics", Access: Admin},
	{Method: "GET", Path: "/v1/admin/metrics/fetch-latency", Access: Admin},
	{Method: "GET", Path: "/v1/admin/metrics/guest", Access: Admin},

	{Method: "GET", Path: "/v1/admin/planningcenter/events", Access: Admin},
	{Method: "GET", Path: "/v1/admin/planningcenter/events/:id/locations", Access: Admin},
}
