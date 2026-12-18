package checkinv1

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"kids-checkin/internal/controllers/middleware"
	"kids-checkin/internal/db"
	"kids-checkin/internal/repo/checkin"
	"kids-checkin/internal/repo/manualcheckin"

	"github.com/Masterminds/squirrel"
	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/recover"
	"github.com/gofiber/fiber/v2/middleware/session"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestController_PatchCheckedOutConfirmed(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()

	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err, "Failed to prepare test DB")
	t.Cleanup(cleanup)

	controller := NewController(testDB, store)
	controller.RegisterRoutes(app)

	_, err = squirrel.Delete("checkins").RunWith(testDB).ExecContext(t.Context())
	require.NoError(t, err)
	_, err = squirrel.Delete("locations").RunWith(testDB).ExecContext(t.Context())
	require.NoError(t, err)

	res, err := squirrel.Insert("locations").
		RunWith(testDB).
		Columns("name", "planning_center_id", "event_id").
		Values("location1", "plloc_1234", 1).
		ExecContext(t.Context())
	require.NoError(t, err)
	locationID, _ := res.LastInsertId()

	checkinRepo := checkin.NewRepo(testDB)
	created, err := checkinRepo.CreateCheckin(t.Context(), checkin.Checkin{
		PlanningCenterID: "plc_1234",
		LocationID:       locationID,
		FirstName:        "sam",
		LastName:         "alpha",
		SecurityCode:     "ABC123",
		CheckedOutAt:     time.Date(2022, 1, 1, 12, 0, 0, 0, time.UTC),
	})
	require.NoError(t, err)

	t.Run("success", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_1234/checked_out_confirmed", bytes.NewBufferString("{\"confirmed\":true}"))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		require.Equal(t, fiber.StatusOK, resp.StatusCode)

		var payload Checkin
		err = json.NewDecoder(resp.Body).Decode(&payload)
		require.NoError(t, err)
		require.NotNil(t, payload.CheckedOutConfirmedAt)
		assert.WithinDuration(t, time.Now().UTC(), *payload.CheckedOutConfirmedAt, 2*time.Second)

		checkins, err := checkinRepo.ListCheckins(t.Context(), checkin.Filter{PlanningCenterID: created.PlanningCenterID})
		require.NoError(t, err)
		require.Len(t, checkins, 1)
		assert.WithinDuration(t, time.Now().UTC(), checkins[0].CheckedOutConfirmedAt, 2*time.Second)
	})

	t.Run("not found", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/missing/checked_out_confirmed", bytes.NewBufferString("{\"confirmed\":true}"))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusNotFound, resp.StatusCode)
	})

	t.Run("missing content type", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_1234/checked_out_confirmed", bytes.NewBufferString("{\"confirmed\":true}"))
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusUnsupportedMediaType, resp.StatusCode)
	})

	t.Run("unsupported content type", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_1234/checked_out_confirmed", bytes.NewBufferString("{\"confirmed\":true}"))
		req.Header.Set("Content-Type", "text/plain")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusUnsupportedMediaType, resp.StatusCode)
	})

	t.Run("invalid json", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_1234/checked_out_confirmed", bytes.NewBufferString("{bad"))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("missing confirmed field", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_1234/checked_out_confirmed", bytes.NewBufferString("{}"))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})
}

func TestController_CheckoutsWeb_PreviewTag(t *testing.T) {
	app, store := setupAuthedApp()
	controller := NewController(nil, store)
	controller.RegisterRoutes(app)

	request := func(t *testing.T) string {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts", nil)
		req.Header.Set("Accept", "text/html")
		resp, err := app.Test(req)
		require.NoError(t, err)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		return string(body)
	}

	t.Run("dev injects preview script", func(t *testing.T) {
		t.Setenv("ENVIRONMENT", "dev")
		assert.Contains(t, request(t), "preview.js")
	})

	t.Run("non-dev omits preview script", func(t *testing.T) {
		t.Setenv("ENVIRONMENT", "production")
		assert.NotContains(t, request(t), "preview.js")
	})

	t.Run("menu links rendered server-side", func(t *testing.T) {
		t.Setenv("ENVIRONMENT", "production")
		html := request(t)
		// setupAuthedApp sets role=admin, so admin and logout links appear
		assert.Contains(t, html, `id="manual-checkins-link"`)
		assert.NotContains(t, html, `id="guest-checkin-link"`)
		assert.Contains(t, html, `id="admin-link"`)
		assert.Contains(t, html, `id="logout-link"`)
		assert.NotContains(t, html, `id="login-link"`)
		assert.NotContains(t, html, "<!-- kebab-menu-links -->")
	})
}

func varyHas(vary, token string) bool {
	for _, part := range strings.Split(vary, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
}

func TestController_CheckoutsWeb_cacheHeaders(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	NewController(nil, store).RegisterRoutes(app)

	req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts", nil)
	req.Header.Set("Accept", "text/html")
	resp, err := app.Test(req)
	require.NoError(t, err)
	t.Cleanup(func() { resp.Body.Close() })
	require.Equal(t, fiber.StatusOK, resp.StatusCode)

	assert.Equal(t, "private, no-store", resp.Header.Get("Cache-Control"),
		"the page is an authenticated view of child data and must not be stored on a shared device")
	assert.True(t, varyHas(resp.Header.Get("Vary"), fiber.HeaderAccept),
		"the same path serves HTML or JSON depending on Accept")
}

func TestController_CheckoutsWeb_injectsRuntimeConfig(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	NewController(nil, store).RegisterRoutes(app)

	req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts", nil)
	req.Header.Set("Accept", "text/html")
	resp, err := app.Test(req)
	require.NoError(t, err)
	t.Cleanup(func() { resp.Body.Close() })
	require.Equal(t, fiber.StatusOK, resp.StatusCode)

	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	// The page reads its checked_out_after cap from the injected config, so a
	// handler that stops injecting it must fail here. Literals, not the
	// package constants: both routes use 100/1000, so a cross-wired constant
	// would otherwise pass.
	assert.Contains(t, string(body), "maxCheckedOutAfterMs:86400000,maxLimit:1000,defaultLimit:100")
}

func Test_buildFilter_location_group_id(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		url    string
		assert func(t *testing.T, f checkin.Filter, err error)
	}{
		{
			name: "single id",
			url:  "/test?location_group_id=5",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				require.Len(t, f.LocationGroupIDs, 1)
				assert.Equal(t, int64(5), f.LocationGroupIDs[0])
				assert.Equal(t, int64(5), f.LocationGroupID)
			},
		},
		{
			name: "repeated",
			url:  "/test?location_group_id=1&location_group_id=2",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.ElementsMatch(t, []int64{1, 2}, f.LocationGroupIDs)
			},
		},
		{
			name: "comma",
			url:  "/test?location_group_id=1,2",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.ElementsMatch(t, []int64{1, 2}, f.LocationGroupIDs)
			},
		},
		{
			name: "comma with spaces",
			url:  "/test?location_group_id=1,%202",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.ElementsMatch(t, []int64{1, 2}, f.LocationGroupIDs)
			},
		},
		{
			name: "mixed repeated and comma",
			url:  "/test?location_group_id=1,2&location_group_id=3",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.ElementsMatch(t, []int64{1, 2, 3}, f.LocationGroupIDs)
			},
		},
		{
			name: "include_unassigned=1",
			url:  "/test?include_unassigned=1",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.True(t, f.IncludeUnassigned)
			},
		},
		{
			name: "include_unassigned=true",
			url:  "/test?include_unassigned=true",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.True(t, f.IncludeUnassigned)
			},
		},
		{
			name: "include_unassigned with filter",
			url:  "/test?location_group_id=10&include_unassigned=1",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.True(t, f.IncludeUnassigned)
				assert.ElementsMatch(t, []int64{10}, f.LocationGroupIDs)
				assert.Equal(t, int64(10), f.LocationGroupID)
			},
		},
		{
			name: "parse error non-numeric",
			url:  "/test?location_group_id=abc",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.Error(t, err)
				assert.Contains(t, err.Error(), "cannot parse location_group_id")
			},
		},
		{
			name: "zero id treated as no filter",
			url:  "/test?location_group_id=0",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.Empty(t, f.LocationGroupIDs)
			},
		},
		{
			name: "malformed unrelated param does not drop repeated ids",
			url:  "/test?a=1;2&location_group_id=1&location_group_id=2",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.NoError(t, err)
				assert.ElementsMatch(t, []int64{1, 2}, f.LocationGroupIDs)
			},
		},
		{
			name: "parse error in comma list",
			url:  "/test?location_group_id=1,abc",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.Error(t, err)
				assert.Contains(t, err.Error(), "cannot parse location_group_id")
			},
		},
		{
			name: "negative id",
			url:  "/test?location_group_id=-1",
			assert: func(t *testing.T, f checkin.Filter, err error) {
				require.Error(t, err)
				assert.Contains(t, err.Error(), "location_group_id must be positive")
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app := fiber.New()
			var got checkin.Filter
			var gotErr error
			app.Get("/test", func(c *fiber.Ctx) error {
				got, gotErr = buildFilter(c)
				return c.SendStatus(fiber.StatusOK)
			})
			req := httptest.NewRequest(http.MethodGet, tc.url, nil)
			_, err := app.Test(req)
			require.NoError(t, err)
			tc.assert(t, got, gotErr)
		})
	}
}

func Test_checkedOutAfterAllowed(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)

	tests := []struct {
		name            string
		checkedOutAfter time.Time
		bypassed        bool
		want            bool
	}{
		{"zero time means omitted", time.Time{}, false, true},
		{"future time", now.Add(time.Hour), false, true},
		{"within the window", now.Add(-31 * time.Minute), false, true},
		{"exactly 24 hours ago", now.Add(-maxCheckoutsWindow), false, true},
		{"just older than 24 hours", now.Add(-maxCheckoutsWindow - time.Nanosecond), false, false},
		{"far past", now.Add(-100000 * time.Hour), false, false},
		{"far past with bypass", now.Add(-100000 * time.Hour), true, true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, checkedOutAfterAllowed(tc.checkedOutAfter, now, tc.bypassed))
		})
	}
}

func TestController_Checkouts_conditionalPolling(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)
	c := NewController(testDB, store)
	c.RegisterRoutes(app)

	_, err = squirrel.Delete("checkins").RunWith(testDB).ExecContext(t.Context())
	require.NoError(t, err)

	locRes, err := squirrel.Insert("locations").
		RunWith(testDB).
		Columns("name", "planning_center_id", "event_id").
		Values("nursery", "plloc_cond", 1).
		ExecContext(t.Context())
	require.NoError(t, err)
	locationID, err := locRes.LastInsertId()
	require.NoError(t, err)

	addChild := func(t *testing.T, pcID, first, last string) {
		t.Helper()
		_, err := squirrel.Insert("checkins").
			RunWith(testDB).
			Columns("planning_center_id", "location_id", "first_name", "last_name", "security_code", "checked_out_at").
			Values(pcID, locationID, first, last, "ABC123", time.Now().UTC()).
			ExecContext(t.Context())
		require.NoError(t, err)
	}

	poll := func(t *testing.T, ifNoneMatch string) *http.Response {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=100", nil)
		req.Header.Set("Accept", "application/json")
		if ifNoneMatch != "" {
			req.Header.Set("If-None-Match", ifNoneMatch)
		}
		resp, err := app.Test(req)
		require.NoError(t, err)
		return resp
	}

	t.Run("200 carries a validator but forbids storing the body", func(t *testing.T) {
		resp := poll(t, "")
		require.Equal(t, fiber.StatusOK, resp.StatusCode)
		assert.NotEmpty(t, resp.Header.Get("ETag"),
			"a conditional client still gets a validator to revalidate with")
		assert.Equal(t, "private, no-store", resp.Header.Get("Cache-Control"),
			"the browser must not retain PII; the page keeps the validator in memory instead")
		assert.True(t, varyHas(resp.Header.Get("Vary"), fiber.HeaderAcceptEncoding),
			"the body varies once compression is applied")
		assert.True(t, varyHas(resp.Header.Get("Vary"), fiber.HeaderAccept),
			"this route content-negotiates on Accept, so that is a selection variable too")
	})

	t.Run("matching validator returns 304 with no body", func(t *testing.T) {
		first := poll(t, "")
		etag := first.Header.Get("ETag")
		require.NotEmpty(t, etag)
		first.Body.Close()

		second := poll(t, etag)
		defer second.Body.Close()
		assert.Equal(t, fiber.StatusNotModified, second.StatusCode)

		body, err := io.ReadAll(second.Body)
		require.NoError(t, err)
		assert.Empty(t, body, "a 304 must not resend the payload")
		assert.Equal(t, etag, second.Header.Get("ETag"),
			"the validator should be echoed so a conditional client can keep using it")
		assert.Equal(t, "private, no-store", second.Header.Get("Cache-Control"),
			"a 304 still updates cache metadata, so it must repeat the no-store directive")
		assert.True(t, varyHas(second.Header.Get("Vary"), fiber.HeaderAcceptEncoding),
			"a 304 varies on the encoding it selected")
		assert.True(t, varyHas(second.Header.Get("Vary"), fiber.HeaderAccept),
			"a 304 varies on the representation it selected")
	})

	t.Run("changed data returns 200 with a new validator", func(t *testing.T) {
		before := poll(t, "")
		beforeETag := before.Header.Get("ETag")
		before.Body.Close()

		addChild(t, "plc_new", "jamie", "zeta")

		after := poll(t, beforeETag)
		defer after.Body.Close()
		assert.Equal(t, fiber.StatusOK, after.StatusCode,
			"a newly arrived child must not be hidden behind a stale validator")
		assert.NotEqual(t, beforeETag, after.Header.Get("ETag"))

		var payload CheckoutsResponse
		require.NoError(t, json.NewDecoder(after.Body).Decode(&payload))
		assert.Len(t, payload.Checkins, 1)
		assert.Equal(t, "jamie", payload.Checkins[0].FirstName)
	})

	t.Run("confirmed mutation returns 200 with a new validator", func(t *testing.T) {
		addChild(t, "plc_confirm", "robin", "omega")
		before := poll(t, "")
		beforeETag := before.Header.Get("ETag")
		require.NotEmpty(t, beforeETag)
		before.Body.Close()

		req := httptest.NewRequest(http.MethodPatch, "/v1/checkins/plc_confirm/checked_out_confirmed",
			bytes.NewBufferString(`{"confirmed":true}`))
		req.Header.Set("Content-Type", "application/json")
		patchResp, err := app.Test(req)
		require.NoError(t, err)
		require.Equal(t, fiber.StatusOK, patchResp.StatusCode)
		patchResp.Body.Close()

		after := poll(t, beforeETag)
		defer after.Body.Close()
		assert.Equal(t, fiber.StatusOK, after.StatusCode,
			"a confirmed checkout must not be hidden behind a stale validator")
		assert.NotEqual(t, beforeETag, after.Header.Get("ETag"))
	})

	t.Run("200 declares a JSON content type", func(t *testing.T) {
		resp := poll(t, "")
		defer resp.Body.Close()
		require.Equal(t, fiber.StatusOK, resp.StatusCode)
		assert.Equal(t, fiber.MIMEApplicationJSON, resp.Header.Get("Content-Type"),
			"the poll is a JSON API; anything sniffing the content type depends on this")
	})

	t.Run("HTML branch carries no ETag", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts", nil)
		req.Header.Set("Accept", "text/html")
		resp, err := app.Test(req)
		require.NoError(t, err)
		t.Cleanup(func() { resp.Body.Close() })
		require.Equal(t, fiber.StatusOK, resp.StatusCode)
		assert.Empty(t, resp.Header.Get("ETag"),
			"only the poll payload is validated; the page itself is already cache-busted by asset hashing")
	})
}

// TestController_Checkouts_compressionIntegration runs the real poll route
// behind the real compress middleware. Both pieces set Vary and both touch the
// response body, so they are worth exercising together rather than only in
// isolation: this is the only test that would notice if the compress
// middleware stopped being registered in server.go.
func TestController_Checkouts_compressionIntegration(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	app.Use(middleware.Compress())
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)
	NewController(testDB, store).RegisterRoutes(app)

	// Enough children to clear fasthttp's 200-byte compression floor.
	locRes, err := squirrel.Insert("locations").
		RunWith(testDB).
		Columns("name", "planning_center_id", "event_id").
		Values("nursery", "plloc_ci", 1).
		ExecContext(t.Context())
	require.NoError(t, err)
	locationID, err := locRes.LastInsertId()
	require.NoError(t, err)
	first := []string{"sam", "jamie", "robin", "dana", "kai", "morgan", "ellis", "quinn"}
	last := []string{"alpha", "zeta", "beta", "gamma", "delta", "omega", "kappa", "sigma"}
	for i := range 30 {
		_, err := squirrel.Insert("checkins").
			RunWith(testDB).
			Columns("planning_center_id", "location_id", "first_name", "last_name", "security_code", "checked_out_at").
			Values(fmt.Sprintf("plc_ci_%02d", i), locationID, first[i%len(first)], last[i%len(last)], "ABC123", time.Now().UTC()).
			ExecContext(t.Context())
		require.NoError(t, err)
	}

	poll := func(t *testing.T, ifNoneMatch string) *http.Response {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=100", nil)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Accept-Encoding", "gzip")
		if ifNoneMatch != "" {
			req.Header.Set("If-None-Match", ifNoneMatch)
		}
		resp, err := app.Test(req)
		require.NoError(t, err)
		return resp
	}

	t.Run("poll is compressed and still identifies itself as JSON", func(t *testing.T) {
		resp := poll(t, "")
		defer resp.Body.Close()
		require.Equal(t, fiber.StatusOK, resp.StatusCode)

		assert.Equal(t, "gzip", resp.Header.Get("Content-Encoding"),
			"the poll is the largest recurring transfer; it must be compressed")
		assert.Equal(t, fiber.MIMEApplicationJSON, resp.Header.Get("Content-Type"))

		// app.Test reads the response with http.ReadResponse, which does no
		// decompression, so this is the byte count that crosses the wire.
		compressed, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		zr, err := gzip.NewReader(bytes.NewReader(compressed))
		require.NoError(t, err)
		decoded, err := io.ReadAll(zr)
		require.NoError(t, err)
		assert.Contains(t, string(decoded), "sam")

		var payload CheckoutsResponse
		require.NoError(t, json.Unmarshal(decoded, &payload))
		assert.Len(t, payload.Checkins, 30)
	})

	t.Run("Vary is not duplicated by the compress middleware", func(t *testing.T) {
		resp := poll(t, "")
		defer resp.Body.Close()
		assert.Equal(t, []string{"Accept-Encoding, Accept"}, resp.Header.Values("Vary"),
			"the handler sets Vary and fasthttp also sets it; it must not be listed twice")
	})

	t.Run("revalidation through the compress middleware returns an empty 304", func(t *testing.T) {
		first := poll(t, "")
		etag := first.Header.Get("ETag")
		require.NotEmpty(t, etag)
		first.Body.Close()

		second := poll(t, etag)
		defer second.Body.Close()
		require.Equal(t, fiber.StatusNotModified, second.StatusCode)
		assert.Empty(t, second.Header.Get("Content-Encoding"),
			"a bodyless 304 must not claim to be encoded")
		body, err := io.ReadAll(second.Body)
		require.NoError(t, err)
		assert.Empty(t, body)
	})
}

func TestController_Checkouts_filter_validation(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)
	c := NewController(testDB, store)
	c.RegisterRoutes(app)

	t.Run("invalid location_group_id returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?location_group_id=abc", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("negative location_group_id returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?location_group_id=-1", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("limit=0 returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=0", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("negative limit returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=-1", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("non-numeric limit returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=abc", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("limit above the maximum returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=999999999", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusBadRequest, resp.StatusCode)
	})

	t.Run("limit at the maximum is accepted", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=1000", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusOK, resp.StatusCode)
	})

	// The checkouts page (internal/web/src/checkouts-solid) sends limit=100
	// on every poll.
	t.Run("limit=100 used by the checkouts page is accepted", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=100", nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		assert.Equal(t, fiber.StatusOK, resp.StatusCode)
	})

	// buildFilter is unexported but this package can exercise it directly.
	filterApp := fiber.New()
	filterApp.Get("/filter", func(c *fiber.Ctx) error {
		f, err := buildFilter(c)
		if err != nil {
			return err
		}
		return c.JSON(fiber.Map{"limit": f.Limit})
	})
	decodeLimit := func(t *testing.T, target string) int {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		resp, err := filterApp.Test(req)
		require.NoError(t, err)
		require.Equal(t, fiber.StatusOK, resp.StatusCode)
		defer resp.Body.Close()

		var payload struct {
			Limit int `json:"limit"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&payload))
		return payload.Limit
	}

	// The checkouts page sends limit=100 on every poll; an omitted limit
	// must get the same bound rather than the whole table.
	t.Run("omitted limit defaults to 100", func(t *testing.T) {
		assert.Equal(t, 100, decodeLimit(t, "/filter"))
	})

	t.Run("explicit limit overrides the default", func(t *testing.T) {
		assert.Equal(t, 5, decodeLimit(t, "/filter?limit=5"))
	})

	pollCheckouts := func(t *testing.T, target string) (int, string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		return resp.StatusCode, string(body)
	}

	t.Run("checked_out_after within 24 hours returns 200", func(t *testing.T) {
		status, _ := pollCheckouts(t, "/v1/checkins/checkouts?checked_out_after=-31m")
		assert.Equal(t, fiber.StatusOK, status)
	})

	t.Run("checked_out_after at the 24 hour boundary returns 200", func(t *testing.T) {
		status, _ := pollCheckouts(t, "/v1/checkins/checkouts?checked_out_after=-24h")
		assert.Equal(t, fiber.StatusOK, status)
	})

	t.Run("future checked_out_after returns 200", func(t *testing.T) {
		status, _ := pollCheckouts(t, "/v1/checkins/checkouts?checked_out_after=1h")
		assert.Equal(t, fiber.StatusOK, status)
	})

	t.Run("malformed checked_out_after returns 400", func(t *testing.T) {
		status, body := pollCheckouts(t, "/v1/checkins/checkouts?checked_out_after=garbage")
		assert.Equal(t, fiber.StatusBadRequest, status)
		assert.Contains(t, body, "cannot parse checked_out_after")
	})
}

func TestController_Checkouts_location_group_filtering(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)
	c := NewController(testDB, store)
	c.RegisterRoutes(app)

	_, err = testDB.Exec(`INSERT INTO location_groups (id, name) VALUES (10, 'grp10'), (20, 'grp20'), (30, 'grp30')`)
	require.NoError(t, err)

	locID := func(name, group string) int64 {
		t.Helper()
		var groupSQL any
		if group == "" {
			groupSQL = nil
		} else {
			groupSQL = group
		}
		res, err := squirrel.Insert("locations").
			RunWith(testDB).
			Columns("name", "planning_center_id", "event_id", "location_group_id").
			Values(name, name, 1, groupSQL).
			ExecContext(t.Context())
		require.NoError(t, err)
		id, _ := res.LastInsertId()
		return id
	}
	loc10 := locID("plc_10", "10")
	loc20 := locID("plc_20", "20")
	locNull := locID("plc_null", "")
	locExcluded := locID("plc_excluded", "30")

	checkinRepo := checkin.NewRepo(testDB)
	for _, l := range []struct {
		pc string
		id int64
	}{{"plc_10", loc10}, {"plc_20", loc20}, {"plc_null", locNull}, {"plc_excluded", locExcluded}} {
		_, err = checkinRepo.CreateCheckin(t.Context(), checkin.Checkin{
			PlanningCenterID: l.pc,
			LocationID:       l.id,
			FirstName:        "f",
			LastName:         "l",
			SecurityCode:     "S1",
			CheckedOutAt:     time.Now().UTC().Add(-time.Minute),
		})
		require.NoError(t, err)
	}

	manualRepo := manualcheckin.NewRepo(testDB)
	_, err = manualRepo.CreateManualCheckin(t.Context(), manualcheckin.ManualCheckin{
		FirstName:    "manual",
		LastName:     "kid",
		CheckedOutAt: time.Now().UTC().Add(-time.Minute),
	})
	require.NoError(t, err)

	idsFor := func(t *testing.T, url string) (map[string]bool, CheckoutsResponse) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, url, nil)
		req.Header.Set("Accept", "application/json")
		resp, err := app.Test(req)
		require.NoError(t, err)
		require.Equal(t, fiber.StatusOK, resp.StatusCode)
		var payload CheckoutsResponse
		err = json.NewDecoder(resp.Body).Decode(&payload)
		require.NoError(t, err)
		ids := map[string]bool{}
		for _, c := range payload.Checkins {
			ids[c.PlanningCenterID] = true
		}
		return ids, payload
	}

	t.Run("multiple groups plus unassigned returns union", func(t *testing.T) {
		ids, payload := idsFor(t, "/v1/checkins/checkouts?location_group_id=10&location_group_id=20&include_unassigned=1")
		assert.True(t, ids["plc_10"])
		assert.True(t, ids["plc_20"])
		assert.True(t, ids["plc_null"])
		assert.False(t, ids["plc_excluded"])
		assert.Len(t, payload.ManualCheckins, 1)
	})

	t.Run("multiple groups without unassigned returns assigned only", func(t *testing.T) {
		ids, payload := idsFor(t, "/v1/checkins/checkouts?location_group_id=10&location_group_id=20")
		assert.True(t, ids["plc_10"])
		assert.True(t, ids["plc_20"])
		assert.False(t, ids["plc_null"])
		assert.False(t, ids["plc_excluded"])
		assert.Len(t, payload.ManualCheckins, 1)
	})

	t.Run("no group filter still returns manual checkins", func(t *testing.T) {
		_, payload := idsFor(t, "/v1/checkins/checkouts")
		assert.Len(t, payload.ManualCheckins, 1)
	})

	t.Run("empty location filter hides manual checkins", func(t *testing.T) {
		_, payload := idsFor(t, "/v1/checkins/checkouts?location_group_id=")
		assert.Len(t, payload.ManualCheckins, 0)
	})

	// A populated group filter and include_unassigned both take the same
	// "filter applies to checkins only" branch, so assert them together.
	t.Run("checkin-only filters leave manual checkins visible", func(t *testing.T) {
		_, payload := idsFor(t, "/v1/checkins/checkouts?location_group_id=10")
		assert.Len(t, payload.ManualCheckins, 1)

		_, payload = idsFor(t, "/v1/checkins/checkouts?include_unassigned=1")
		assert.Len(t, payload.ManualCheckins, 1)
	})
}

func setupAuthedApp() (*fiber.App, *session.Store) {
	app := fiber.New()
	store := session.New()
	app.Use(func(c *fiber.Ctx) error {
		sess, _ := store.Get(c)
		sess.Set("authenticated", true)
		sess.Set("role", "admin")
		if err := sess.Save(); err != nil {
			return err
		}
		return c.Next()
	})
	return app, store
}

type errSessionStore struct{}

func (e *errSessionStore) RegisterType(i any) {}
func (e *errSessionStore) Get(c *fiber.Ctx) (*session.Session, error) {
	return nil, errors.New("session error")
}
func (e *errSessionStore) Reset() error           { return nil }
func (e *errSessionStore) Delete(id string) error { return nil }

// A session store that errors returns a nil *session.Session. AuthRequired
// discards that error (sess, _ := sessionStore.Get(c)) and then calls
// sess.Get, so the request dies in the middleware and recover.New turns the
// panic into a 500. This asserts the app does not crash the process on a
// session-store failure; the handler's own 500 branch is never reached.
// TODO(auth): AuthRequired should handle the error from sessionStore.Get and
// return a 500 itself, at which point this should assert that body instead.
func TestCheckouts_SessionStoreFailureDoesNotCrash(t *testing.T) {
	t.Parallel()
	app := fiber.New()
	app.Use(recover.New())
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)
	controller := NewController(testDB, &errSessionStore{})
	controller.RegisterRoutes(app)

	req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts", nil)
	req.Header.Set("Accept", "application/json")
	resp, err := app.Test(req)
	require.NoError(t, err)
	assert.Equal(t, fiber.StatusInternalServerError, resp.StatusCode)
}

func TestController_Checkouts_hotPath(t *testing.T) {
	t.Parallel()
	app, store := setupAuthedApp()

	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)

	NewController(testDB, store).RegisterRoutes(app)

	_, err = testDB.Exec(`INSERT INTO location_groups (id, name) VALUES (7, 'grp7')`)
	require.NoError(t, err)

	locRes, err := squirrel.Insert("locations").
		RunWith(testDB).
		Columns("name", "planning_center_id", "event_id", "location_group_id").
		Values("nursery", "plloc_hp", 1, 7).
		ExecContext(t.Context())
	require.NoError(t, err)
	locationID, err := locRes.LastInsertId()
	require.NoError(t, err)

	checkinRepo := checkin.NewRepo(testDB)
	_, err = checkinRepo.CreateCheckin(t.Context(), checkin.Checkin{
		PlanningCenterID: "plc_hp",
		LocationID:       locationID,
		FirstName:        "hot",
		LastName:         "path",
		SecurityCode:     "ABC123",
		CheckedOutAt:     time.Now().UTC().Add(-time.Minute),
	})
	require.NoError(t, err)

	manualRepo := manualcheckin.NewRepo(testDB)
	_, err = manualRepo.CreateManualCheckin(t.Context(), manualcheckin.ManualCheckin{
		FirstName:    "manual",
		LastName:     "hp",
		CheckedOutAt: time.Now().UTC().Add(-time.Minute),
	})
	require.NoError(t, err)

	poll := func(t *testing.T, ifNoneMatch string) *http.Response {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/v1/checkins/checkouts?limit=100&checked_out_after=-20m", nil)
		req.Header.Set("Accept", "application/json")
		if ifNoneMatch != "" {
			req.Header.Set("If-None-Match", ifNoneMatch)
		}
		resp, err := app.Test(req)
		require.NoError(t, err)
		return resp
	}

	t.Run("returns checkins and manual checkins with mapped group", func(t *testing.T) {
		resp := poll(t, "")
		defer resp.Body.Close()
		require.Equal(t, fiber.StatusOK, resp.StatusCode)

		var payload CheckoutsResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&payload))
		require.Len(t, payload.Checkins, 1)
		assert.Equal(t, "plc_hp", payload.Checkins[0].PlanningCenterID)
		require.NotNil(t, payload.Checkins[0].LocationGroupID)
		assert.Equal(t, int64(7), *payload.Checkins[0].LocationGroupID)
		assert.Len(t, payload.ManualCheckins, 1)
	})

	t.Run("revalidates to 304 on unchanged poll", func(t *testing.T) {
		first := poll(t, "")
		etag := first.Header.Get("ETag")
		require.NotEmpty(t, etag)
		first.Body.Close()

		second := poll(t, etag)
		defer second.Body.Close()
		assert.Equal(t, fiber.StatusNotModified, second.StatusCode)

		body, err := io.ReadAll(second.Body)
		require.NoError(t, err)
		assert.Empty(t, body)
	})
}
