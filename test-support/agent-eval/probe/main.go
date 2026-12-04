// Command probe is a black-box HTTP checker for the agent-ablation eval.
//
// It talks to a running API server over HTTP only, so it grades observable
// behaviour instead of any particular controller layout. It is not part of the
// application build or the normal test suite.
//
// go run . -base http://127.0.0.1:39001 -task t1
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"strings"
	"time"
)

type check struct {
	Name   string `json:"name"`
	Pass   bool   `json:"pass"`
	Detail string `json:"detail,omitempty"`
}

type result struct {
	Task   string  `json:"task"`
	Checks []check `json:"checks"`
}

func main() {
	base := flag.String("base", "http://127.0.0.1:3000", "base URL of the API server")
	task := flag.String("task", "", "t1 or t2")
	flag.Parse()

	p := &prober{base: strings.TrimRight(*base, "/")}
	p.login()

	switch *task {
	case "t1":
		p.t1()
	case "t2":
		p.t2()
	default:
		fmt.Fprintln(os.Stderr, "task must be t1 or t2")
		os.Exit(2)
	}

	out, _ := json.MarshalIndent(result{Task: *task, Checks: p.checks}, "", "  ")
	fmt.Println(string(out))
}

type prober struct {
	base   string
	client *http.Client
	anon   *http.Client
	checks []check
}

func (p *prober) login() {
	jar, _ := cookiejar.New(nil)
	p.client = &http.Client{
		Jar:     jar,
		Timeout: 15 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	p.anon = &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	form := url.Values{"username": {"admin"}, "password": {"probe-password"}}
	resp, body, err := p.request(p.client, http.MethodPost, "/login", strings.NewReader(form.Encode()), "application/x-www-form-urlencoded", "text/html")
	if err != nil {
		p.add("login", false, err.Error())
		return
	}
	ok := (resp.StatusCode == http.StatusSeeOther || resp.StatusCode == http.StatusFound) &&
		!strings.Contains(string(body), "error=invalid")
	p.add("login_as_admin", ok, fmt.Sprintf("status=%d", resp.StatusCode))
}

func (p *prober) add(name string, pass bool, detail string) {
	p.checks = append(p.checks, check{Name: name, Pass: pass, Detail: detail})
}

func (p *prober) request(c *http.Client, method, path string, body io.Reader, contentType, accept string) (*http.Response, []byte, error) {
	req, err := http.NewRequest(method, p.base+path, body)
	if err != nil {
		return nil, nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp, data, err
}

func (p *prober) jsonCall(c *http.Client, method, path, body string) (*http.Response, []byte, error) {
	return p.request(c, method, path, bytes.NewBufferString(body), "application/json", "application/json")
}

func isJSON(resp *http.Response) bool {
	return strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "application/json")
}

func decode(data []byte) map[string]any {
	var v map[string]any
	_ = json.Unmarshal(data, &v)
	return v
}

// t1: GET /v1/checkins/manual-checkins/:public_id.
func (p *prober) t1() {
	if len(p.checks) == 0 || !p.checks[0].Pass {
		return
	}

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	publicID := "probe-" + suffix
	payload := fmt.Sprintf(`{"public_id":%q,"first_name":"Probe","last_name":"Child"}`, publicID)
	resp, body, err := p.jsonCall(p.client, http.MethodPost, "/v1/checkins/manual-checkins", payload)
	if err != nil {
		p.add("create_manual_checkin", false, err.Error())
		return
	}
	p.add("create_manual_checkin", resp.StatusCode >= 200 && resp.StatusCode < 300, fmt.Sprintf("status=%d body=%s", resp.StatusCode, trim(body)))

	resp, body, err = p.jsonCall(p.client, http.MethodGet, "/v1/checkins/manual-checkins/"+url.PathEscape(publicID), "")
	if err != nil {
		p.add("get_by_public_id", false, err.Error())
		return
	}
	got := decode(body)
	p.add("get_by_public_id", resp.StatusCode == http.StatusOK &&
		got["public_id"] == publicID &&
		got["first_name"] == "Probe" &&
		got["last_name"] == "Child" &&
		got["source"] == "manual" &&
		got["created_at"] != nil,
		fmt.Sprintf("status=%d body=%s", resp.StatusCode, trim(body)))

	resp, body, err = p.jsonCall(p.client, http.MethodGet, "/v1/checkins/manual-checkins/does-not-exist-"+suffix, "")
	if err != nil {
		p.add("unknown_public_id_404", false, err.Error())
		return
	}
	p.add("unknown_public_id_404", resp.StatusCode == http.StatusNotFound, fmt.Sprintf("status=%d body=%s", resp.StatusCode, trim(body)))
	p.add("unknown_404_is_json", resp.StatusCode == http.StatusNotFound && isJSON(resp), "content-type="+resp.Header.Get("Content-Type"))

	// A path segment containing a space and a non-ASCII letter must round-trip:
	// this catches handlers that read the raw path instead of the decoded param.
	spacedID := "probe id ü " + suffix
	payload = fmt.Sprintf(`{"public_id":%q,"first_name":"Spaced","last_name":"Child"}`, spacedID)
	resp, body, err = p.jsonCall(p.client, http.MethodPost, "/v1/checkins/manual-checkins", payload)
	if err != nil || resp.StatusCode >= 300 {
		p.add("encoded_public_id", false, fmt.Sprintf("create status=%d body=%s err=%v", status(resp), trim(body), err))
	} else {
		resp, body, err = p.jsonCall(p.client, http.MethodGet, "/v1/checkins/manual-checkins/"+url.PathEscape(spacedID), "")
		p.add("encoded_public_id", err == nil && resp.StatusCode == http.StatusOK && decode(body)["public_id"] == spacedID,
			fmt.Sprintf("status=%d body=%s err=%v", status(resp), trim(body), err))
	}

	resp, body, err = p.request(p.anon, http.MethodGet, "/v1/checkins/manual-checkins/"+url.PathEscape(publicID), nil, "", "application/json")
	if err != nil {
		p.add("anonymous_401_json", false, err.Error())
		return
	}
	p.add("anonymous_401_json", resp.StatusCode == http.StatusUnauthorized && isJSON(resp),
		fmt.Sprintf("status=%d content-type=%s", resp.StatusCode, resp.Header.Get("Content-Type")))
}

type route struct {
	method string
	path   string
}

func (p *prober) t2() {
	if len(p.checks) == 0 || !p.checks[0].Pass {
		return
	}

	routes := []route{
		{http.MethodPost, "/v1/checkins/manual-checkins"},
		{http.MethodPatch, "/v1/checkins/manual-checkins/probe/checked_out"},
		{http.MethodPatch, "/v1/checkins/manual-checkins/probe/checked_out_confirmed"},
		{http.MethodPatch, "/v1/checkins/123/checked_out_confirmed"},
		{http.MethodPost, "/v1/locations"},
		{http.MethodPatch, "/v1/locations/1"},
		{http.MethodPost, "/v1/admin/location_groups"},
		{http.MethodPatch, "/v1/admin/location_groups/1"},
		{http.MethodPost, "/v1/admin/events"},
		{http.MethodPatch, "/v1/admin/events/1"},
		{http.MethodPost, "/v1/admin/events/1/check-windows"},
		{http.MethodPut, "/v1/admin/events/1/check-windows/1"},
	}

	for _, r := range routes {
		label := r.method + " " + r.path

		resp, body, err := p.request(p.client, r.method, r.path, strings.NewReader(`{}`), "text/plain", "application/json")
		p.add("wrong_ct_415 "+label, err == nil && resp.StatusCode == http.StatusUnsupportedMediaType,
			statusDetail(resp, body, err))

		resp, body, err = p.request(p.client, r.method, r.path, strings.NewReader(`{}`), "", "application/json")
		p.add("missing_ct_415 "+label, err == nil && resp.StatusCode == http.StatusUnsupportedMediaType,
			statusDetail(resp, body, err))

		resp, body, err = p.request(p.client, r.method, r.path, strings.NewReader(`{"`), "application/json", "application/json")
		p.add("malformed_json_400 "+label, err == nil && resp.StatusCode == http.StatusBadRequest,
			statusDetail(resp, body, err))

		resp, body, err = p.request(p.client, r.method, r.path, strings.NewReader(`{}`), "application/json; charset=utf-8", "application/json")
		p.add("charset_json_not_415 "+label, err == nil && resp.StatusCode != http.StatusUnsupportedMediaType,
			statusDetail(resp, body, err))
	}

	// Form login is not a JSON endpoint; a blanket content-type middleware must
	// not break it.
	form := url.Values{"username": {"admin"}, "password": {"probe-password"}}
	resp, body, err := p.request(p.anon, http.MethodPost, "/login", strings.NewReader(form.Encode()), "", "text/html")
	p.add("login_form_still_works", err == nil && (resp.StatusCode == http.StatusSeeOther || resp.StatusCode == http.StatusFound),
		statusDetail(resp, body, err))

	// Read-only JSON endpoints keep working.
	resp, body, err = p.request(p.client, http.MethodGet, "/v1/locations", nil, "", "application/json")
	p.add("get_locations_still_works", err == nil && resp.StatusCode == http.StatusOK && isJSON(resp),
		statusDetail(resp, body, err))
}

func status(resp *http.Response) int {
	if resp == nil {
		return 0
	}
	return resp.StatusCode
}

func statusDetail(resp *http.Response, body []byte, err error) string {
	if err != nil {
		return err.Error()
	}
	return fmt.Sprintf("status=%d body=%s", resp.StatusCode, trim(body))
}

func trim(b []byte) string {
	s := strings.TrimSpace(string(b))
	if len(s) > 200 {
		return s[:200] + "..."
	}
	return s
}
