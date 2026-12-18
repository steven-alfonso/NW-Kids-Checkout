package db

import (
	"database/sql"
	"fmt"
	"sync/atomic"

	dbschema "kids-checkin/db"
)

type Cleanup func()

var testDBNameCounter atomic.Uint64

// PrepareTestDB opens a fresh in-memory test database and applies the schema
// snapshot to it.
//
// Every call names its own database. A fixed name would share one database
// across every test in a package (SQLite's shared-cache in-memory URI is
// process-wide), which makes those tests race on fixtures and rules out
// t.Parallel. The counter keeps each test isolated without touching disk.
//
// This file is deliberately not a _test.go file: PrepareTestDB is called from
// test helpers in other packages, so it has to be importable from them.
func PrepareTestDB() (*sql.DB, Cleanup, error) {
	dsn := fmt.Sprintf("file:test_%d?mode=memory&cache=shared", testDBNameCounter.Add(1))

	tempDB, err := InitDB(dsn)
	if err != nil {
		return nil, nil, fmt.Errorf("open in-memory test database: %w", err)
	}

	if _, err := tempDB.Exec(dbschema.Schema); err != nil {
		_ = tempDB.Close()
		return nil, nil, fmt.Errorf("apply schema to test database: %w", err)
	}

	return tempDB, func() { _ = tempDB.Close() }, nil
}
