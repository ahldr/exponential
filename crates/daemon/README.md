# Local services

## Browser preview

Run `nix develop -c cargo run --locked -p exponential-daemon --example web`.
Open the printed numeric loopback URL and enter the printed web access token.
The bundled page checks the API and lists domain command names; it does not
show the host vault or provide editing. Press Enter in the terminal to stop it.
The token is displayed in the terminal, not written to the vault or included
in the URL. Do not share it. The page keeps it in the password field until
closed or cleared; it is not saved in browser storage.

`WebServer` is also embeddable. `WebToken::generate()` creates a fresh
operating-system-random credential for each server instance, independent of
the TCP credential. The embedding application must transfer it to the user
over a trusted local channel and keep it out of logs and the vault. Each API
request requires that token in a bearer authorization header, an exact Origin
matching the server's numeric loopback address and port, and JSON content.
All requests require the exact Host, including the port. No CORS access is
granted. Registered methods have the same authority as on TCP: only register
handlers that the browser should be allowed to invoke. The body limit is
65,536 bytes, with a ten-second body-read timeout. HTTP headers and connection
counts do not yet have application-configured limits; do not expose this service
through a proxy or to untrusted local users.

The HTTP API accepts one JSON-RPC 2.0 request per `POST /api`; notifications
return HTTP 204. Authentication is per request, so `auth.authenticate` is not
available over HTTP. Error envelopes and method registration otherwise match
the TCP protocol below. Assets are bundled in the daemon binary. The egui
preview is not bundled or served by this initial service.

## Local JSON-RPC protocol

The daemon crate provides an embeddable loopback TCP server, not a standalone
daemon executable. The embedding application supplies the address, authentication
token and method registry. There is currently no standard token provisioning or
service discovery mechanism; keep tokens outside the vault.

## Version and transport

Requests and responses use JSON-RPC **2.0**: every request must include
`"jsonrpc":"2.0"`. This is the only supported protocol version. There is no
separate application protocol version or version-negotiation method yet.

Connect to the configured IPv4 or IPv6 loopback address. Send one UTF-8 JSON
object per line, terminated by LF or CRLF; responses are UTF-8 JSON objects
terminated by LF. The default request limit is 65,536 bytes, excluding the
line ending; the embedding application can configure it. An oversized frame
receives an error with a null ID and the connection closes. HTTP requests are
not supported. Default read and write timeouts are 30 and 10 seconds, and the
default connection limit is 64; these are also configurable.

An object may contain only `jsonrpc`, `method`, `params` and `id`. The method
must be a nonempty string, `params` must be an object or array when present,
and `id` must be a string, number or null. Batch arrays are not supported.
A valid request without an `id` is a notification: it is executed but receives
no response, including on method or authentication errors. Malformed requests
receive an error even if they omit an ID. Use an ID for authentication so the
client can confirm success.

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
| `-32600` | Invalid request, including an unsupported version or batch |
| `-32601` | Method not found after authentication |
| `-32602` | Invalid parameters for the selected method |
| `-32001` | Authentication required or invalid token |
| `-32002` | Request frame exceeds the configured limit; connection closes |

Registered handlers may return additional structured errors. Clients should
branch on codes rather than message text.
