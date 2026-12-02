# NW Kids Checkout

The web service volunteers open on their phones to see which children have left which rooms, and to confirm each child was collected. Children are checked in through Planning Center; this service keeps only the checkouts.

## People

**Child**:
A young person attending a Kids service. Every row on the checkouts board is one.
_Avoid_: kid, person, guest

## Attendance

**Checkout**:
A **Child** leaving a **Location**. For a child from **Planning Center** this is the only event the service ever learns of — the record is created already checked out, with no recorded arrival behind it.
_Avoid_: check-in, check-out, pickup

**Manual Checkin**:
A **Child** checked in by a volunteer instead of through **Planning Center**. Unlike a **Checkout**, it exists from the moment the child arrives, and stays **Pending** until a **Checkout** is recorded for it.
_Avoid_: manual checkout, walk-up

**Pending**:
A **Manual Checkin** whose **Child** has arrived but has not been checked out yet.

**Checked Out**:
The state of a **Child** who has left. Every **Checkout** describes one.
_Avoid_: called, collected

**Confirmed**:
A **Checkout** a volunteer has marked as finished, meaning the **Child** was handed to whoever came for them. A **Confirmed** **Checkout** is never **Overdue**.

**Overdue**:
A **Checkout** that is still unconfirmed five minutes or more after the **Child** left. The board's colour steps are presentation, not a definition of urgency.
_Avoid_: late

**Security Code**:
The number **Planning Center** issues for a **Child** so a volunteer can confirm who is collecting them. **Manual Checkins** have none.
_Avoid_: pickup code, safety claim tag

**Unassigned**:
The board's bucket for **Checkouts** whose **Location** belongs to no **LocationGroup**.

## Places

**Location**:
A room in the Planning Center location tree, and the smallest place the board reports against.
_Avoid_: room, site, campus

**LocationGroup**:
An age-banded grouping of **Locations** that the board filters by — Nursery, Kids Jr, Kids. The copy volunteers read calls the same thing a *department*.
_Avoid_: group

## Planning Center

**Planning Center**:
The external check-in system that owns the children, the rooms and the services. This service copies **Checkouts** out of it and never writes back. Usually abbreviated PCO.
_Avoid_: PC API, Planning Center Online

**Event**:
A recurring Kids service — Weekend Experience, Wednesday Night Live — under which **Locations** and **Checkouts** are organised.
_Avoid_: session

**Check Window**:
The weekly span during which the **Checkout Fetcher** may poll an **Event**.

**Checkout Fetcher**:
The background worker that imports new **Checkouts** from **Planning Center**.
_Avoid_: sync, import job

**Fetch Latency**:
The delay between a **Child** being checked out in **Planning Center** and this service importing that **Checkout**.
_Avoid_: lag, delay

## Access

**Session**:
A staff member's authenticated login. Never a **Child**'s visit.
_Avoid_: visit, login
