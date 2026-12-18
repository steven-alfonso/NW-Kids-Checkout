// Package testdb provides the per-test database helper shared by tests
// outside internal/db. Only _test.go files import it, so it is never
// linked into the shipped binary.
package testdb

import (
	"database/sql"
	"testing"

	"kids-checkin/internal/db"

	"github.com/stretchr/testify/require"
)

// NewTestDB opens a fresh isolated in-memory database for a test and
// registers its cleanup. It is the testing.T counterpart to
// db.PrepareTestDB, which returns the cleanup and error for callers
// that drive their own setup.
func NewTestDB(t *testing.T) *sql.DB {
	t.Helper()

	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err, "Failed to prepare test DB")
	t.Cleanup(cleanup)

	return testDB
}
