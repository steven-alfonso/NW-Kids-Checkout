package middleware

import (
	"mime"
	"strings"

	"github.com/gofiber/fiber/v2"
)

// RequireJSON rejects a request whose Content-Type is not JSON before the
// handler runs. It parses the media type, so parameters such as
// "charset=utf-8" are accepted, and it accepts structured syntax suffixes
// such as "application/merge-patch+json".
//
// Mount it per route, after auth: an anonymous caller should get 401, not 415.
func RequireJSON() fiber.Handler {
	return func(c *fiber.Ctx) error {
		contentType := c.Get(fiber.HeaderContentType)
		if contentType == "" {
			return fiber.NewError(fiber.StatusUnsupportedMediaType, "unsupported media type")
		}

		mediaType, _, err := mime.ParseMediaType(contentType)
		if err != nil {
			return fiber.NewError(fiber.StatusUnsupportedMediaType, "unsupported media type")
		}
		if mediaType != fiber.MIMEApplicationJSON && !strings.HasSuffix(mediaType, "+json") {
			return fiber.NewError(fiber.StatusUnsupportedMediaType, "unsupported media type")
		}

		return c.Next()
	}
}
