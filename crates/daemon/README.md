# Local JSON-RPC protocol

The daemon crate provides an embeddable loopback TCP server, not a standalone
daemon executable. The embedding application supplies the address, authentication
token and method registry. There is currently no standard token provisioning or
service discovery mechanism; keep tokens outside the vault.

## Version and transport

Requests and responses use JSON-RPC **2.0**: every request must include
`"jsonrpc":"2.0"`. This is the only supported protocol version. There is no
separate application protocol version or version-negotiation method yet.

Connect to the configured IPv4 or IPv6 loopback address. Send one UTF-8 JSON
object or batch array per line, terminated by LF or CRLF; responses are UTF-8 JSON values
terminated by LF. The default request limit is 65,536 bytes, excluding the
line ending; the embedding application can configure it. An oversized frame
receives an error with a null ID and the connection closes. HTTP requests are
not supported. Default read and write timeouts are 30 and 10 seconds, and the
default connection limit is 64; these are also configurable.

An object may contain only `jsonrpc`, `method`, `params` and `id`. The method
must be a nonempty string, `params` must be an object or array when present,
and `id` must be a string, number or null.
A valid request without an `id` is a notification: it is executed but receives
no response, including on method or authentication errors. Malformed requests
receive an error even if they omit an ID. Use an ID for authentication so the
client can confirm success.

A batch contains 1–64 requests, subject to the same frame limit. Empty or
larger batches are rejected before any item executes. Items execute in order,
including authentication, and responses are returned in order as one array;
notifications have no response. A batch of only notifications has no response.
Each item succeeds or fails independently: batches are not transactions, do not
roll back earlier results, and provide no retry or deduplication guarantee.

## Authentication and built-in methods

Each connection starts unauthenticated. Call `auth.authenticate` with an object
containing only `token` before calling other methods. A successful response
authenticates that connection; reconnecting requires authentication again.
Unauthenticated calls to other methods return an authorization error.

The following exchange uses a placeholder token, one JSON object per line:

```json
{"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":"example-token"},"id":1}
{"jsonrpc":"2.0","result":{"authenticated":true},"id":1}
{"jsonrpc":"2.0","method":"system.ping","id":2}
{"jsonrpc":"2.0","result":{"status":"ok"},"id":2}
{"jsonrpc":"2.0","method":"system.commands","id":3}
{"jsonrpc":"2.0","result":{"commands":["node.create","node.set_workflow_state","node.set_parent","node.set_rank","relationship.add","node.edit_title","node.archive","node.delete"]},"id":3}
```

`system.ping` and `system.commands` accept omitted parameters, an empty object
or an empty array. They are present when the embedding application uses
`MethodRegistry::with_builtins()`. `system.commands` lists the shared domain
command names, not the registered RPC methods or their parameter schemas.
Those names are not automatically callable over RPC. An embedding application
may register additional methods; there is no RPC method enumeration yet. For
domain command schemas, see `exp schema` and the
[CLI reference](../cli/README.md).

## Optional change feed and retry ledger

An embedder can register a `ChangeFeed` and one or more mutation handlers
through a shared `RetryLedger`. Neither is registered by default; neither
connects to a vault automatically. The embedder must publish verified changes,
including external changes, and use the handler's actor when recording them.
Actors are client-supplied attribution labels, not authenticated identities.

The embedder must give each feed lifetime a unique stream string that is never
reused after a restart. `changes.subscribe` accepts no parameters and returns
the current position, for example `{"stream":"...","cursor":3}`. Poll with
`changes.poll` and that object as parameters. The response has the same
fields plus `events`, each containing `sequence`, `actor` and `change`.
Pass the returned stream and cursor, without `events`, to the next poll.
The feed retains the latest 128 changes, each at most 4,096 encoded bytes.
Error `-32005` means the cursor is too old, ahead, or from another stream:
subscribe again, rescan authoritative state, then poll for changes during the
scan; repeat if the cursor expires. Subscriptions are polling
cursors, not server-pushed notifications or durable history. The embedder must
coordinate its snapshot and subscription to avoid missing concurrent changes.

`VaultChanges` connects a `VaultWatcher` and index to a feed. The embedder must
run an initial `force_reconcile`, then keep calling `wait_and_reconcile` and
force a full reconcile after suspected missed events. Successful reconciliation
with changes publishes `{"kind":"vault.invalidated"}` with actor `filesystem`;
this identifies the observation source, not who edited the file. Clients must
refresh authoritative state rather than treating it as a per-file change log.
Failed reconciliation also publishes an invalidation and returns the error.
Notification failures are returned separately; the owner must stop relying on
the feed and arrange client resynchronization. This adapter does not run a
background watcher or publish changes made outside its reconciliation calls.

A ledger-registered method takes `{"actor":"...","retry_key":"...",
"command":...}`. Actor and key must be nonblank and at most 128 UTF-8 bytes;
the encoded command is limited to 65,536 bytes.
The handler receives the actor and command. Across connections, the same key,
method, actor and command returns the retained result or error without another
handler call. Reuse with different contents fails with `-32003`; no key is
evicted, and the 257th distinct key fails with `-32004` before calling the
handler. An outcome exceeding 65,536 encoded bytes is replaced with retained
error `-32007`; the operation may have happened. `-32006` signals unavailable
in-memory state. Do not retry with a new key after an uncertain outcome.

The ledger serializes registered calls and exists only for its process lifetime.
Handlers must not recursively invoke a method registered with the same ledger.
It is not a durable exactly-once guarantee: after a crash or restart, a retry
can execute again. Handlers must validate commands and persist edits safely;
this contract does not implement a vault mutation backend, atomic batches,
recovery or event persistence. Handler errors are retained even if the handler
has made a partial change. A panic poisons the ledger and prevents further calls
rather than risking a duplicate.

## Errors

Errors have a JSON-RPC envelope containing `error.code`, `error.message`, an
optional `error.data` and `id`. The ID is null when it cannot be determined.
For example:

```json
{"jsonrpc":"2.0","method":"system.ping","id":4}
{"jsonrpc":"2.0","error":{"code":-32001,"message":"authentication required"},"id":4}
```

| Code | Meaning |
| --- | --- |
| `-32700` | Invalid JSON or UTF-8 |
| `-32600` | Invalid request, including an unsupported version or invalid batch size |
| `-32601` | Method not found after authentication |
| `-32602` | Invalid parameters for the selected method |
| `-32001` | Authentication required or invalid token |
| `-32002` | Request frame exceeds the configured limit; connection closes |

Registered handlers may return additional structured errors. Clients should
branch on codes rather than message text.
