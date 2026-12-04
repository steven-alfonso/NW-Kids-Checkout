package planningcenter

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"time"

	"kids-checkin/internal/logger"
)

type defaultClient struct {
	httpClient *http.Client
	baseURL    string
	clientID   string
	secret     string
}

// maxCheckoutPagesPerEvent is the defensive upper bound on how many pages of
// check_ins the client will follow for a single event before giving up. The
// Planning Center API terminates pagination with an empty "next" link, so this
// cap should never be reached in practice; it exists only to guard against a
// pathological API response that never terminates. Reaching it returns
// ErrPaginationLimitExceeded rather than silently truncating checkouts.
const maxCheckoutPagesPerEvent = 100

func (client *defaultClient) GetLocationsForEvent(ctx context.Context, eventID string) ([]Location, error) {
	getURL, err := url.JoinPath(client.baseURL, "check-ins", "v2", "events", eventID, "locations")
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, getURL, nil)
	if err != nil {
		return nil, err
	}

	req.SetBasicAuth(client.clientID, client.secret)
	req.Header.Set("Accept", "application/vnd.api+json")

	resp, err := client.httpClient.Do(req)
	if err != nil {
		return nil, err
	}

	defer resp.Body.Close()

	by, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}

	if resp.StatusCode >= http.StatusInternalServerError {
		return nil, &ServerError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, &ClientError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}

	decoded := locationsForEventResponse{}
	err = json.Unmarshal(by, &decoded)
	if err != nil {
		return nil, err
	}

	uniqueLocations := map[string]Location{}

	for _, location := range decoded.Data {
		var parentID *string
		if location.Relationships.Parent.Data != nil && location.Relationships.Parent.Data.ID != "" {
			parentID = &location.Relationships.Parent.Data.ID
		}
		uniqueLocations[location.ID] = Location{
			ID:       location.ID,
			Name:     location.Attributes.Name,
			ParentID: parentID,
		}
	}

	locations := make([]Location, 0, len(uniqueLocations))
	for _, loc := range uniqueLocations {
		locations = append(locations, loc)
	}

	sort.Slice(locations, func(i, j int) bool {
		if locations[i].ParentID == nil && locations[j].ParentID == nil {
			return locations[i].Name < locations[j].Name
		}

		if locations[i].ParentID != nil && locations[j].ParentID != nil {
			if *locations[i].ParentID != *locations[j].ParentID {
				return *locations[i].ParentID < *locations[j].ParentID
			}
			return locations[i].Name < locations[j].Name
		}
		return locations[i].ParentID == nil
	})

	return locations, nil
}

func (client *defaultClient) GetEventByID(ctx context.Context, eventID string) (Event, error) {
	if eventID == "" {
		return Event{}, errors.New("event id is required")
	}

	getURL, err := url.JoinPath(client.baseURL, "check-ins", "v2", "events", eventID)
	if err != nil {
		return Event{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, getURL, nil)
	if err != nil {
		return Event{}, err
	}

	req.SetBasicAuth(client.clientID, client.secret)
	req.Header.Set("Accept", "application/vnd.api+json")

	resp, err := client.httpClient.Do(req)
	if err != nil {
		return Event{}, err
	}

	defer resp.Body.Close()

	by, err := io.ReadAll(resp.Body)
	if err != nil {
		return Event{}, err
	}

	if resp.StatusCode >= http.StatusInternalServerError {
		return Event{}, &ServerError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return Event{}, &ClientError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}

	var decoded eventByIDResponse
	if err := json.Unmarshal(by, &decoded); err != nil {
		return Event{}, err
	}

	return Event{
		ID:   decoded.Data.ID,
		Name: decoded.Data.Attributes.Name,
	}, nil
}

func (client *defaultClient) GetCheckoutsForEvent(ctx context.Context, eventID string, checkedOutOnOrAfter time.Time, limit int) ([]Checkout, error) {
	log := logger.FromContext(ctx)

	if checkedOutOnOrAfter.IsZero() && limit == 0 {
		return nil, errors.New("checked_out_on_or_after and limit cannot both be empty")
	}

	data := make([]Checkout, 0)
	iterations := 0

	getURL, err := url.JoinPath(client.baseURL, "check-ins", "v2", "events", eventID, "check_ins")
	if err != nil {
		return nil, err
	}

	q := url.Values{}
	q.Add("filter", "checked_out")
	q.Add("order", "-checked_out_at")
	q.Add("include", "locations")

	if limit > 0 {
		q.Add("per_page", strconv.Itoa(min(limit, 25)))
	}

	getURL += "?" + q.Encode()

	done := false

	log.InfoContext(ctx, "getting checkins for event", slog.String("event_id", eventID), slog.String("checked_out_on_or_after", checkedOutOnOrAfter.Format(time.RFC3339)))

	for {
		iterations++
		if iterations > maxCheckoutPagesPerEvent {
			return nil, fmt.Errorf("get checkouts for event %s: %w", eventID, ErrPaginationLimitExceeded)
		}
		err := func() error {
			if ctx.Err() != nil {
				done = true
				return nil
			}

			defer func(start time.Time) {
				log.InfoContext(ctx, "got checkins for event", slog.String("event_id", eventID), slog.Int64("duration_ms", time.Since(start).Milliseconds()))
			}(time.Now())

			req, err := http.NewRequestWithContext(ctx, http.MethodGet, getURL, nil)
			if err != nil {
				return err
			}

			req.SetBasicAuth(client.clientID, client.secret)
			req.Header.Set("Accept", "application/vnd.api+json")

			resp, err := client.httpClient.Do(req)
			if err != nil {
				if errors.Is(err, context.DeadlineExceeded) {
					return &TimeoutError{Err: err}
				}
				var netErr net.Error
				if errors.As(err, &netErr) && netErr.Timeout() {
					return &TimeoutError{Err: err}
				}
				return err
			}

			defer resp.Body.Close()

			by, err := io.ReadAll(resp.Body)
			if err != nil {
				return err
			}

			if resp.StatusCode == http.StatusNotFound {
				return nil
			}

			decoded := checkinResponse{}
			err = json.Unmarshal(by, &decoded)
			if err != nil {
				return err
			}

			var td []Checkout
			td, done = getFilteredResults(decoded, checkedOutOnOrAfter, limit)
			if len(td) > 0 {
				data = append(data, td...)
			}
			if done {
				return nil
			}

			getURL = decoded.Links.Next
			if getURL == "" {
				done = true
			}

			return nil
		}()
		if err != nil {
			return nil, err
		}
		if done {
			break
		}
	}
	return data, nil
}

func (client *defaultClient) GetLocation(ctx context.Context, locationID string, includeAssociatedLocations bool) ([]Location, error) {
	getURL, err := url.JoinPath(client.baseURL, "check-ins", "v2", "locations", locationID)
	if err != nil {
		return nil, err
	}

	if includeAssociatedLocations {
		q := url.Values{}
		q.Add("include", "locations")
		getURL += "?" + q.Encode()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, getURL, nil)
	if err != nil {
		return nil, err
	}

	req.SetBasicAuth(client.clientID, client.secret)
	req.Header.Set("Accept", "application/vnd.api+json")

	resp, err := client.httpClient.Do(req)
	if err != nil {
		return nil, err
	}

	defer resp.Body.Close()

	by, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}

	if resp.StatusCode >= http.StatusInternalServerError {
		return nil, &ServerError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, &ClientError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}

	decoded := locationByIDResponse{}
	err = json.Unmarshal(by, &decoded)
	if err != nil {
		return nil, err
	}

	uniqueLocations := map[string]Location{}
	var parentID *string
	if decoded.Data.Relationships.Parent.Data.ID != "" {
		parentID = &decoded.Data.Relationships.Parent.Data.ID
	}
	uniqueLocations[decoded.Data.ID] = Location{
		ID:       decoded.Data.ID,
		Name:     decoded.Data.Attributes.Name,
		ParentID: parentID,
	}

	for _, location := range decoded.Included {
		var incParentID *string
		if location.Relationships.Parent.Data.ID != "" {
			incParentID = &location.Relationships.Parent.Data.ID
		}

		uniqueLocations[location.ID] = Location{
			ID:       location.ID,
			Name:     location.Attributes.Name,
			ParentID: incParentID,
		}
	}

	locations := make([]Location, 0, len(uniqueLocations))
	for _, loc := range uniqueLocations {
		locations = append(locations, loc)
	}

	sort.Slice(locations, func(i, j int) bool {
		if locations[i].ParentID == nil && locations[j].ParentID == nil {
			return locations[i].Name < locations[j].Name
		}

		if locations[i].ParentID != nil && locations[j].ParentID != nil {
			if *locations[i].ParentID != *locations[j].ParentID {
				return *locations[i].ParentID < *locations[j].ParentID
			}
			return locations[i].Name < locations[j].Name
		}
		return locations[i].ParentID == nil
	})

	return locations, nil
}

func (client *defaultClient) GetEvents(ctx context.Context) ([]Event, string, error) {
	getURL, err := url.JoinPath(client.baseURL, "check-ins", "v2", "events")
	if err != nil {
		return nil, "", err
	}

	q := url.Values{}
	q.Add("filter", "not_archived")
	getURL += "?" + q.Encode()

	return client.getEventsByURL(ctx, getURL)
}

func (client *defaultClient) GetEventsFromNextURL(ctx context.Context, nextURL string) ([]Event, string, error) {
	if nextURL == "" {
		return nil, "", errors.New("next url is required")
	}

	return client.getEventsByURL(ctx, nextURL)
}

func (client *defaultClient) getEventsByURL(ctx context.Context, getURL string) ([]Event, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, getURL, nil)
	if err != nil {
		return nil, "", err
	}

	req.SetBasicAuth(client.clientID, client.secret)
	req.Header.Set("Accept", "application/vnd.api+json")

	resp, err := client.httpClient.Do(req)
	if err != nil {
		return nil, "", err
	}

	defer resp.Body.Close()

	by, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, "", err
	}

	if resp.StatusCode >= http.StatusBadRequest {
		return nil, "", &ClientError{
			statusCode: resp.StatusCode,
			errMsg:     string(by),
		}
	}

	var decoded eventsResponse
	if err := json.Unmarshal(by, &decoded); err != nil {
		return nil, "", err
	}

	events := make([]Event, 0, len(decoded.Data))
	for _, data := range decoded.Data {
		events = append(events, Event{
			ID:   data.ID,
			Name: data.Attributes.Name,
		})
	}

	return events, decoded.Links.Next, nil
}

func getFilteredResults(decoded checkinResponse, checkedOutOnOrAfter time.Time, limit int) (data []Checkout, done bool) {
	fetchedAt := time.Now().UTC()
	for _, item := range decoded.Data {
		if item.Attributes.CheckedOutAt.Before(checkedOutOnOrAfter.Add(-1 * time.Second)) {
			done = true
			return
		}

		plLocationID := ""
		if len(item.Relationships.Locations.Data) != 0 {
			plLocationID = item.Relationships.Locations.Data[0].ID
		}

		data = append(data, Checkout{
			ID:                       item.ID,
			FirstName:                item.Attributes.FirstName,
			LastName:                 item.Attributes.LastName,
			CheckedOutAt:             item.Attributes.CheckedOutAt,
			FetchedAt:                fetchedAt,
			SecurityCode:             item.Attributes.SecurityCode,
			PlanningCenterLocationID: plLocationID,
		})
		if limit > 0 && len(data) >= limit {
			done = true
			return
		}
	}
	return
}
