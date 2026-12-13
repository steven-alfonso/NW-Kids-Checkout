package middleware

import (
	"net/http/httptest"
	"testing"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRequireJSON(t *testing.T) {
	t.Parallel()
	app := fiber.New()
	app.Post("/json", RequireJSON(), func(c *fiber.Ctx) error {
		return c.SendStatus(fiber.StatusNoContent)
	})

	tests := []struct {
		name        string
		contentType string
		want        int
	}{
		{name: "missing", contentType: "", want: fiber.StatusUnsupportedMediaType},
		{name: "text", contentType: "text/plain", want: fiber.StatusUnsupportedMediaType},
		{name: "xml", contentType: "application/xml", want: fiber.StatusUnsupportedMediaType},
		{name: "malformed", contentType: "json", want: fiber.StatusUnsupportedMediaType},
		{name: "json", contentType: "application/json", want: fiber.StatusNoContent},
		{name: "json with charset", contentType: "application/json; charset=utf-8", want: fiber.StatusNoContent},
		{name: "structured suffix", contentType: "application/merge-patch+json", want: fiber.StatusNoContent},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequestWithContext(t.Context(), fiber.MethodPost, "/json", nil)
			if tt.contentType != "" {
				req.Header.Set(fiber.HeaderContentType, tt.contentType)
			}
			resp, err := app.Test(req)
			require.NoError(t, err)
			defer resp.Body.Close()
			assert.Equal(t, tt.want, resp.StatusCode)
		})
	}
}
