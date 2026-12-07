package controllers

import (
	"database/sql"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"kids-checkin/internal/controllers/apicontract"
	"kids-checkin/internal/db"

	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/session"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var updateAPIDocs = flag.Bool("update-api-docs", false, "rewrite docs/api.md from apicontract.Routes")

// TestAPIContractMatchesRegisteredRoutes is the single place that notices a
// route being added, removed, or changing access class. It reads route
// registration calls from the controller sources, so a route registered
// without a literal path fails here rather than silently escaping the contract.
func TestAPIContractMatchesRegisteredRoutes(t *testing.T) {
	t.Parallel()
	registered := registeredSourceRoutes(t)

	expected := make(map[string]apicontract.Access, len(apicontract.Routes))
	for _, route := range apicontract.Routes {
		key := route.Method + " " + route.Path
		_, duplicate := expected[key]
		require.False(t, duplicate, "duplicate contract entry: %s", key)
		expected[key] = route.Access
	}

	for key, access := range expected {
		got, ok := registered[key]
		assert.True(t, ok, "contract lists %s (%s) but no controller registers it", key, access)
		if ok {
			assert.Equal(t, access, got.Access, "access class for %s", key)
		}
	}
	for key := range registered {
		_, ok := expected[key]
		assert.True(t, ok, "%s is registered but missing from apicontract.Routes", key)
	}
}

// TestAPIContractAccessMatchesBehaviour proves each route's access class with
// HTTP requests. Anonymous requests to protected routes must get 401 before
// the handler runs; non-admin sessions must get 403 on admin routes. Requests
// carry no JSON body, so a mutation stops at the content-type guard and no
// handler reaches Planning Center.
func TestAPIContractAccessMatchesBehaviour(t *testing.T) {
	t.Parallel()
	testDB, cleanup, err := db.PrepareTestDB()
	require.NoError(t, err)
	t.Cleanup(cleanup)

	anon := newContractApp(testDB, "", "")
	user := newContractApp(testDB, "user", "")

	for _, route := range apicontract.Routes {
		t.Run(route.Method+" "+route.Path, func(t *testing.T) {
			path := concretePath(route.Path)

			status := contractStatus(t, anon, route.Method, path)
			if route.Access == apicontract.Public {
				assert.NotEqual(t, fiber.StatusUnauthorized, status, "public route must not require a session")
			} else {
				assert.Equal(t, fiber.StatusUnauthorized, status, "protected route must reject anonymous callers")
			}

			status = contractStatus(t, user, route.Method, path)
			if route.Access == apicontract.Admin {
				assert.Equal(t, fiber.StatusForbidden, status, "admin route must reject a non-admin session")
			} else {
				assert.NotEqual(t, fiber.StatusForbidden, status, "non-admin route must allow a non-admin session")
			}
		})
	}
}

// TestMutatingRoutesRequireJSON encodes the request-media rule: every mutating
// API route mounts RequireJSON before its handler.
func TestMutatingRoutesRequireJSON(t *testing.T) {
	t.Parallel()
	for key, route := range registeredSourceRoutes(t) {
		method, _, _ := strings.Cut(key, " ")
		switch method {
		case "POST", "PATCH", "PUT":
			assert.True(t, route.JSONGuarded, "%s must mount middleware.RequireJSON()", key)
		}
	}
}

// TestContentTypeValidationIsCentralized is the lint for the rule that used to
// be prose: no controller may parse Content-Type itself. RequireJSON is the one
// implementation, so charset and +json handling cannot drift per handler.
func TestContentTypeValidationIsCentralized(t *testing.T) {
	t.Parallel()
	controllersDir := filepath.Join(moduleRoot(t), "internal", "controllers")
	allowed := filepath.Join("middleware", "json.go")

	err := filepath.WalkDir(controllersDir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		rel, err := filepath.Rel(controllersDir, path)
		if err != nil {
			return err
		}
		if rel == allowed {
			return nil
		}

		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || !isSelector(call.Fun, "ParseMediaType") {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if ok {
				if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "mime" {
					t.Errorf("%s parses Content-Type directly; mount middleware.RequireJSON() instead", rel)
				}
			}
			return true
		})
		return nil
	})
	require.NoError(t, err)
}

// TestAPIDocsAreCurrent keeps docs/api.md generated from the contract.
func TestAPIDocsAreCurrent(t *testing.T) {
	t.Parallel()
	root := moduleRoot(t)
	path := filepath.Join(root, "docs", "api.md")
	want := renderAPIDocs()

	if *updateAPIDocs {
		require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o755))
		require.NoError(t, os.WriteFile(path, []byte(want), 0o644))
		return
	}

	got, err := os.ReadFile(path)
	require.NoError(t, err, "docs/api.md is missing; run go test ./internal/controllers -run TestAPIDocsAreCurrent -update-api-docs")
	assert.Equal(t, want, string(got), "docs/api.md is stale; run go test ./internal/controllers -run TestAPIDocsAreCurrent -update-api-docs")
}

func renderAPIDocs() string {
	var b strings.Builder
	b.WriteString("# API routes\n\n")
	b.WriteString("Generated from `internal/controllers/apicontract/contract.go`.\n")
	b.WriteString("Do not edit by hand; run\n")
	b.WriteString("`go test ./internal/controllers -run TestAPIDocsAreCurrent -update-api-docs`.\n\n")
	b.WriteString("| Method | Path | Access |\n")
	b.WriteString("| --- | --- | --- |\n")
	for _, route := range apicontract.Routes {
		fmt.Fprintf(&b, "| %s | `%s` | %s |\n", route.Method, route.Path, route.Access)
	}
	return b.String()
}

func newContractApp(testDB *sql.DB, role, username string) *fiber.App {
	store := session.New()
	app := fiber.New(fiber.Config{ErrorHandler: errorHandler})
	if role != "" {
		app.Use(func(c *fiber.Ctx) error {
			sess, err := store.Get(c)
			if err != nil {
				return err
			}
			sess.Set("authenticated", true)
			sess.Set("role", role)
			sess.Set("username", username)
			if err := sess.Save(); err != nil {
				return err
			}
			return c.Next()
		})
	}
	registerRoutes(app, testDB, store, nil)
	return app
}

func contractStatus(t *testing.T, app *fiber.App, method, path string) int {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, path, nil)
	req.Header.Set(fiber.HeaderAccept, fiber.MIMEApplicationJSON)
	resp, err := app.Test(req, 10_000)
	require.NoError(t, err)
	defer resp.Body.Close()
	return resp.StatusCode
}

var pathParam = regexp.MustCompile(`:[A-Za-z_]+`)

func concretePath(path string) string {
	return pathParam.ReplaceAllString(path, "1")
}

// unwiredControllers are packages that still contain route registrations but
// are deliberately not mounted by registerRoutes. The guest kiosk is off until
// the revival checklist in docs/expose-the-app-to-the-internet.md is done.
var unwiredControllers = map[string]bool{
	"guestcheckinv1": true,
}

// registeredSourceRoutes parses controller sources instead of Fiber's route
// table: Fiber also exposes group middleware as routes, and those phantoms
// would otherwise have to be filtered by guesswork.
type sourceRoute struct {
	Access      apicontract.Access
	JSONGuarded bool
}

func registeredSourceRoutes(t *testing.T) map[string]sourceRoute {
	t.Helper()
	controllersDir := filepath.Join(moduleRoot(t), "internal", "controllers")

	routes := make(map[string]sourceRoute)
	err := filepath.WalkDir(controllersDir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if unwiredControllers[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		routesInFile, err := parseRoutes(path)
		if err != nil {
			return err
		}
		for key, route := range routesInFile {
			_, duplicate := routes[key]
			if duplicate {
				return fmt.Errorf("route registered twice: %s (%s)", key, path)
			}
			routes[key] = route
		}
		return nil
	})
	require.NoError(t, err)
	return routes
}

func moduleRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	require.NoError(t, err)
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		require.NotEqual(t, parent, dir, "could not find go.mod above the test working directory")
		dir = parent
	}
}

var routeMethods = map[string]bool{
	"Get":    true,
	"Post":   true,
	"Patch":  true,
	"Put":    true,
	"Delete": true,
}

// parseRoutes extracts method+path+access from one controller source file.
// It understands `group := app.Group("/prefix")`, `group.Use(AuthRequired(...))`
// and route calls on either the app or a group.
func parseRoutes(filename string) (map[string]sourceRoute, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, nil, 0)
	if err != nil {
		return nil, fmt.Errorf("parse %s: %w", filename, err)
	}

	prefixes := map[string]string{"app": ""}
	groupAccess := map[string]apicontract.Access{}
	varAccess := map[string]apicontract.Access{}
	routes := map[string]sourceRoute{}

	var parseErr error
	ast.Inspect(file, func(n ast.Node) bool {
		if parseErr != nil {
			return false
		}
		switch node := n.(type) {
		case *ast.AssignStmt:
			if len(node.Lhs) != 1 || len(node.Rhs) != 1 {
				return true
			}
			lhs, ok := node.Lhs[0].(*ast.Ident)
			if !ok {
				return true
			}
			call, ok := node.Rhs[0].(*ast.CallExpr)
			if !ok {
				return true
			}
			if isSelector(call.Fun, "AuthRequired") {
				varAccess[lhs.Name] = accessFromCall(call)
				return true
			}
			if !isSelector(call.Fun, "Group") {
				return true
			}
			recv, ok := call.Fun.(*ast.SelectorExpr).X.(*ast.Ident)
			if !ok {
				return true
			}
			base, ok := prefixes[recv.Name]
			if !ok {
				return true
			}
			path, ok := stringArg(call, 0)
			if !ok {
				parseErr = fmt.Errorf("%s: Group prefix is not a string literal", filename)
				return false
			}
			prefixes[lhs.Name] = joinPath(base, path)

		case *ast.CallExpr:
			sel, ok := node.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			recv, ok := sel.X.(*ast.Ident)
			if !ok {
				return true
			}
			prefix, ok := prefixes[recv.Name]
			if !ok {
				return true
			}

			switch {
			case sel.Sel.Name == "Use":
				access := accessFromArgs(node.Args, varAccess)
				if access > groupAccess[recv.Name] {
					groupAccess[recv.Name] = access
				}
			case routeMethods[sel.Sel.Name]:
				path, ok := stringArg(node, 0)
				if !ok {
					parseErr = fmt.Errorf("%s: route on %s has a non-literal path", filename, recv.Name)
					return false
				}
				access := accessFromArgs(node.Args[1:], varAccess)
				if groupAccess[recv.Name] > access {
					access = groupAccess[recv.Name]
				}
				full := joinPath(prefix, path)
				if strings.HasPrefix(full, "/v1/") || strings.HasPrefix(full, "/api/") {
					routes[strings.ToUpper(sel.Sel.Name)+" "+full] = sourceRoute{
						Access:      access,
						JSONGuarded: hasCall(node.Args[1:], "RequireJSON"),
					}
				}
			}
		}
		return true
	})
	if parseErr != nil {
		return nil, parseErr
	}
	return routes, nil
}

func isSelector(expr ast.Expr, name string) bool {
	sel, ok := expr.(*ast.SelectorExpr)
	return ok && sel.Sel.Name == name
}

func stringArg(call *ast.CallExpr, index int) (string, bool) {
	if index >= len(call.Args) {
		return "", false
	}
	lit, ok := call.Args[index].(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return "", false
	}
	value, err := strconv.Unquote(lit.Value)
	return value, err == nil
}

func joinPath(prefix, path string) string {
	if path == "" {
		return prefix
	}
	if prefix == "" {
		if strings.HasPrefix(path, "/") {
			return path
		}
		return "/" + path
	}
	return strings.TrimRight(prefix, "/") + "/" + strings.TrimLeft(path, "/")
}

// accessFromArgs returns the strongest AuthRequired role in the middleware
// arguments. No AuthRequired means Public; AuthRequired with "" means any
// authenticated user; "admin" means Admin. A named handler such as
// `authRequired := middleware.AuthRequired(...)` is resolved through vars.
func accessFromArgs(args []ast.Expr, vars map[string]apicontract.Access) apicontract.Access {
	access := apicontract.Public
	for _, arg := range args {
		switch expr := arg.(type) {
		case *ast.Ident:
			if candidate, ok := vars[expr.Name]; ok && candidate > access {
				access = candidate
			}
		case *ast.CallExpr:
			if isSelector(expr.Fun, "AuthRequired") {
				if candidate := accessFromCall(expr); candidate > access {
					access = candidate
				}
			}
		}
	}
	return access
}

func accessFromCall(call *ast.CallExpr) apicontract.Access {
	role, _ := stringArg(call, 1)
	if role == "admin" {
		return apicontract.Admin
	}
	return apicontract.Authenticated
}

// hasCall reports whether the middleware arguments include a call to name.
func hasCall(args []ast.Expr, name string) bool {
	for _, arg := range args {
		if call, ok := arg.(*ast.CallExpr); ok && isSelector(call.Fun, name) {
			return true
		}
	}
	return false
}
