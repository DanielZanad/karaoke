# Karaoke API

The API is a NestJS application and the backend's HTTP and real-time entry point. It is being built as a **modular monolith with clean/hexagonal boundaries**: application and domain code express Karaoke's rules, while HTTP, database, queue, storage, and external-provider integrations are replaceable adapters.

> **Status:** The repository currently contains the NestJS starter scaffold. The structure below describes the intended destination as features are implemented; it does not imply these directories or features already exist.

## Design goals

- Keep business rules independent of NestJS, HTTP, Prisma, Redis, and third-party providers.
- Put each application action in a focused use case, such as `CreateParty` or `AddSongToQueue`.
- Define ports (repository and service contracts) at the application boundary and implement them in infrastructure.
- Keep controllers and Socket.IO gateways thin: validate/translate input, invoke use cases, and format output.
- Use the same application rules whether an action comes from REST, a socket event, or a background-job callback.
- Keep the API deployable independently from the Rust audio worker.

## Target structure

```text
web/api/
├── src/
│   ├── main.ts                         # Nest application bootstrap
│   ├── app.module.ts                   # Root composition module
│   ├── app/                            # Domain and application core
│   │   ├── entities/                   # Entities, value objects, domain rules
│   │   │   ├── party/
│   │   │   ├── participant/
│   │   │   ├── song/
│   │   │   ├── queue-item/
│   │   │   ├── audio-asset/
│   │   │   └── lyrics/
│   │   ├── use-cases/                  # Application actions, grouped by feature
│   │   │   ├── auth/
│   │   │   ├── songs/
│   │   │   ├── parties/
│   │   │   ├── participants/
│   │   │   ├── queue/
│   │   │   ├── playback/
│   │   │   ├── audio/
│   │   │   └── lyrics/
│   │   ├── repositories/               # Persistence ports/contracts
│   │   ├── storage/                    # File storage ports/contracts
│   │   ├── queues/                     # Background-job ports/contracts
│   │   └── providers/                  # External-service ports/contracts
│   └── infra/                          # Framework and integration adapters
│       ├── http/
│       │   ├── controllers/
│       │   ├── dtos/
│       │   ├── view-models/
│       │   └── auth/
│       ├── realtime/                   # Socket.IO gateways and event mapping
│       ├── database/
│       │   └── prisma/                 # Prisma service, repositories, mappers
│       ├── queues/
│       │   └── bullmq/                 # BullMQ producers and job-status adapters
│       ├── storage/                    # Local and, later, S3-compatible adapters
│       └── providers/
│           └── lrclib/                 # LRCLIB client/adapter
├── test/                               # API-level/e2e tests
└── README.md

packages/
└── database/
    └── prisma/                         # Shared Prisma schema and migrations
```

The tree is a guide, not a requirement to create empty folders up front. Add a feature's files when implementing that feature. Keep contracts close to the application core and concrete technology integrations under `infra`.

## Dependency direction

```text
HTTP controllers / Socket.IO gateways / queue handlers
                         |
                         v
                    Use cases
                    /       \
                   v         v
             Domain rules   Application ports
                                 ^
                                 |
               Prisma / BullMQ / storage / provider adapters
```

- Domain entities and value objects contain business rules and do not import NestJS or infrastructure packages.
- Use cases coordinate domain behavior through application ports; they do not issue Prisma queries or access Redis directly.
- Infrastructure implements the ports and is wired to them by Nest modules at the application boundary.
- Controllers, gateways, and queue handlers translate transport-specific input into use-case requests. They do not duplicate business rules.
- Database models and API response shapes are mapped at the infrastructure boundary instead of leaking into domain entities.

## Feature responsibilities

| Feature | Application responsibilities |
|---|---|
| Auth and users | Host accounts, authentication, and user profiles. |
| Songs | Song metadata, permitted sources, search, and personal libraries. |
| Parties and participants | Party lifecycle, room codes, guest identity, and membership rules. |
| Queue | Add/remove/reorder requests, singer associations, duplicate checks, and limits. |
| Playback | Authoritative playback state and host controls. |
| Audio | Upload records, processing requests, job status, and asset references. |
| Lyrics | Provider lookup, LRC data, synchronization versions, and corrections. |

A feature may expose REST routes, socket events, or both, but all paths should call the same relevant use cases.

## Example request flow

For a guest adding a song to a party:

1. The HTTP controller validates the request DTO and identifies the participant/party context.
2. The controller calls `AddSongToQueue` with an application-level request.
3. The use case applies membership, duplicate, and queue-limit rules, then calls the queue/party repository ports.
4. A Prisma repository adapter persists the change.
5. The application returns a result; the HTTP layer maps it to a response and the real-time adapter broadcasts the corresponding queue update.

For audio processing, the API records the upload and processing state, then dispatches a job through a queue port. The independent Rust worker handles audio processing; API and worker communicate through an explicit job/status contract. The API remains responsible for user-facing authorization and status queries, not CPU-intensive audio work.

## Persistence, storage, and integrations

- **Persistence:** PostgreSQL and Prisma. The Prisma schema and migrations are planned for `packages/database`; API adapters live under `src/infra/database/prisma` and map database records to/from domain entities.
- **Background jobs:** Redis with BullMQ, behind a queue boundary in the API. Define and version the payload/status contract shared with the Rust worker. The worker must use a compatible queue protocol or a separately agreed transport; it should not depend on NestJS internals.
- **Files:** Uploads and processed assets are accessed through storage ports. Start with local storage and keep the API-facing contract suitable for a later S3-compatible adapter.
- **Lyrics:** LRCLIB is accessed through a provider adapter so the application core can use a provider-neutral contract.
- **Real time:** Socket.IO gateways translate events to/from application actions. Party and playback rules remain in use cases and domain code, not in the gateway.

## Testing approach

- Unit-test domain rules without NestJS or external services.
- Unit-test use cases with in-memory/fake implementations of repository, storage, queue, and provider ports.
- Test Prisma, BullMQ, storage, LRCLIB, and Socket.IO adapters at their integration boundaries.
- Add focused HTTP/socket end-to-end tests for important user flows.
- Keep tests beside the code as `*.spec.ts`; the API scaffold uses Vitest.

## Runtime and conventions

This application uses NestJS 12, ECMAScript modules, and TypeScript. Keep ESM conventions in mind: relative TypeScript imports use `.js` extensions, and the test runner is Vitest (`vi.fn()` for mocks). `src/main.ts` is the bootstrap entry point, while `src/app.module.ts` is the composition root. The current scaffold also includes NestJS Observe instrumentation; its setup is described in `AGENTS.md`.

Useful commands from `web/api/`:

```bash
npm run start:dev
npm run build
npm test
npm run test:e2e
```
