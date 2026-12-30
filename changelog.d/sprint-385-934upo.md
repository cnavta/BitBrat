### Changed

- api-gateway rejects an `event.inject.v2` frame whose `payload.event` is not an object. Before, it published a default event instead.
- `qos`, `metadata.debug` and `externalEvent.metadata.userId` on injected events now take effect downstream, as they do on real platform events.

### Fixed

- Events injected with `event.inject.v2` keep every property the client sent, including `externalEvent.rawPayload`, `qos`, `metadata`, `errors` and custom fields. The gateway still owns `v`, `ingress.principal` and `routing`.
- The dev MCP tool `event.send` no longer strips nested fields such as `message.rawPlatformPayload`, `ingress.channel` and `egress.metadata`.
