CREATE TABLE `usage_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`page` text NOT NULL,
	`detail` text NOT NULL,
	`duration_ms` integer,
	`created_at` text NOT NULL,
	CONSTRAINT "usage_events_kind_check" CHECK("usage_events"."kind" in ('feedback', 'search_miss', 'client_error', 'slow', 'api_error', 'action', 'server_error'))
);
