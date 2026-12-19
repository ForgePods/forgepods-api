import { Counter, Gauge, Histogram } from "@prometheus-io/client";

export const requests = new Counter({
    name: "forgepods_http_requests_total",
    help: "Completed dashboard API requests",
    labelNames: ["method", "route", "status"],
});

export const latency = new Histogram({
    name: "forgepods_http_duration_seconds",
    help: "Dashboard API response time",
    buckets: [0.01, 0.05, 0.1, 0.3, 1, 3, 10],
});

export const inFlight = new Gauge({
    name: "forgepods_http_in_flight",
    help: "Dashboard API requests currently being processed",
});
