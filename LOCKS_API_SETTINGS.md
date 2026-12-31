# Shared Calendar Locks API Settings

The shared-calendar Settings page uses `/api/settings/locks-env` to update
`GUESTY_CLIENT_ID` and `GUESTY_CLIENT_SECRET` on the Ocean Pricing backend.
It no longer presents the obsolete browser bearer-token/cookie fields as the
Guesty Open API connection. The browser collector remains a separate connection.
The existing Gaps settings retain their existing destination.

The route requires the existing `SETTINGS_ADMIN_KEY` and allowed page origin.
The existing server-side `RENDER_API_KEY` must have access to the Ocean Pricing
service's metadata, environment-variable updates and deployments. The backend
discovers the service using its exact HTTPS URL. An optional
`RENDER_LOCKS_SERVICE_ID` can specify it, but its URL is still checked before any
write. No user-supplied service ID or arbitrary environment variable is accepted.

Saving requires both new Guesty credentials and updates only those two variables
using Render's per-variable PUT endpoint, then requests one backend deployment.
It does not overwrite the whole environment, call Guesty, import properties,
modify rates, update Gaps or alter lock assignments. This changes the shared
Guesty connection also used by Ocean Pricing and Dot; it is not a separate
physical-lock credential.

Secrets are cleared from the fields after submission and are not written to
browser storage, source files, task storage or response bodies. Partial saves
name only confirmed variable names and require checking deployment state before
retrying. Backend discovery and deployment readiness can be checked from the
page. Initial Render management access still needs to be configured server-side;
the page cannot create that access for itself.

This settings change does not implement persistent Guesty access-token caching
and does not fix a failing browser-collector upload by itself.
