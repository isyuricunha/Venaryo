// Disposable real Venaryo app server(s) for the HTTP and Chromium PIN tests.
import { fork } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const peerOnly = process.argv.includes('--peer');
const directory = peerOnly
  ? undefined
  : await mkdtemp(join(tmpdir(), 'venaryo-pin-'));
if (directory)
  Object.assign(process.env, {
    NODE_ENV: 'test',
    SECRET_KEY: randomBytes(32).toString('hex'),
    DATABASE_URI: `sqlite://${join(directory, 'fixture.sqlite')}`,
    DATA_FOLDER: directory,
    BASE_URL:
      process.argv.includes('--gateway-fixture') &&
      /^https:\/\/127\.0\.0\.1:\d{1,5}$/.test(
        process.env.TEST_MEDIA_ORIGIN ?? ''
      )
        ? process.env.TEST_MEDIA_ORIGIN
        : process.argv.includes('--media-control')
          ? 'https://player.example.test'
          : 'http://127.0.0.1:3000',
    VENARYO_DIRECT_MEDIA_BROWSER_GATE_ENABLED:
      process.argv.includes('--browser-gate') ||
      process.argv.includes('--media-control')
        ? 'true'
        : 'false',
    VENARYO_PRIVATE_MEDIA_HEADERS: process.argv.includes('--private-media')
      ? 'true'
      : 'false',
    LOG_LEVEL: 'info',
    JELLYFIN_PIN_SIGN_IN: 'true',
    // This fixture represents many independent devices authenticating through
    // one loopback IP. Keep the normal limiter, but give the remote-device
    // contract test enough local sign-ins to exercise all identities.
    ...(process.argv.includes('--remote-devices')
      ? {
          JELLYFIN_LOGIN_RATE_LIMIT_MAX_REQUESTS: '30',
          WATCH_STATE_REPORT_ENABLED: 'true',
        }
      : {}),
  });
if (
  process.argv.includes('--gateway-fixture') &&
  !process.argv.includes('--browser-gate')
)
  delete process.env.VENARYO_DIRECT_MEDIA_BROWSER_GATE_ENABLED;
const {
  initDb,
  initialiseConfig,
  closeDb,
  UserRepository,
  ConfigProfileRepository,
  encryptString,
  mintToken,
  config,
} = await import('@aiostreams/core');
let server;
let peer;
let peerExit;
try {
  await initDb(process.env.DATABASE_URI);
  await initialiseConfig();
  const { default: app } = await import('../../src/app.ts');
  const { attachJellyfinWebSocket } =
    await import('../../src/routes/jellyfin/ws.ts');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  attachJellyfinWebSocket(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (peerOnly) {
    // Test-only gate after the peer loads a committed row, before the route
    // checks that revision. The real database, cache and HTTP stack are used.
    const readUser = UserRepository.getUser.bind(UserRepository);
    let readsToHold = 0;
    let releaseRead;
    UserRepository.getUser = async (...args) => {
      const result = await readUser(...args);
      if (readsToHold > 0) {
        readsToHold--;
        const gate = Promise.withResolvers();
        releaseRead = gate.resolve;
        process.send?.('config-read-held');
        await gate.promise;
      }
      return result;
    };
    process.on('message', (command) => {
      if (command?.type === 'hold-config-reads') {
        readsToHold = command.count;
        process.send?.('config-reads-armed');
      }
      if (command === 'release-config-read') {
        releaseRead?.();
        releaseRead = undefined;
      }
    });
    process.once('disconnect', () => releaseRead?.());
    process.send?.({ origin });
  } else {
    const pin = (prefix) =>
      String(randomInt(prefix * 10_000_000 + 1, (prefix + 1) * 10_000_000 - 1));
    const current = pin(1),
      next = pin(2),
      sibling = pin(3),
      wrong = pin(4),
      ownerPin = pin(5);
    const password = randomBytes(20).toString('hex');
    const apiKeyId = randomUUID().replaceAll('-', '');
    const { uuid, encryptedPassword } = await UserRepository.createUser(
      {
        presets: [],
        checkOwned: true,
        formatter: { id: 'gdrive' },
        sortCriteria: { global: [] },
        jellyfin: {
          apiKeys: [
            {
              id: apiKeyId,
              name: 'Fixture key',
              createdAt: new Date().toISOString(),
            },
          ],
        },
        profiles: [
          { id: '', name: 'Fixture owner', lock: ownerPin },
          {
            id: 'viewer',
            name: 'Viewer',
            lock: current,
            ...(process.argv.includes('--remote-devices')
              ? { history: 'shared' }
              : {}),
          },
          {
            id: 'sibling',
            name: 'Sibling',
            lock: sibling,
            ...(process.argv.includes('--remote-devices')
              ? { history: 'shared' }
              : {}),
          },
          { id: 'open', name: 'Open' },
        ],
      },
      password
    );
    // Mail-flow tests need the master config saved as an admin-owned profile
    // (the dashboard inheritance flow reads the password blob by uuid).
    const adminProfile = await ConfigProfileRepository.save('admin', {
      uuid,
      encryptedPassword: encryptString(password).data,
      label: 'Fixture owner',
    });
    if (process.argv.includes('--mail-picker')) {
      await ConfigProfileRepository.update('admin', adminProfile.id, {
        alias: 'stream',
      });
    }
    const apiKey = mintToken({ u: uuid, p: encryptedPassword, a: apiKeyId });
    const legacyToken = process.argv.includes('--gateway-fixture')
      ? mintToken({
          u: uuid,
          p: encryptedPassword,
          k: 'open',
          d: 'legacy-fixture',
        })
      : undefined;
    let peerOrigin;
    if (process.argv.includes('--two-contexts')) {
      peer = fork(process.argv[1], ['--peer'], {
        stdio: ['ignore', 1, 2, 'ipc'],
      });
      peerExit = once(peer, 'exit');
      const [message] = await Promise.race([
        once(peer, 'message'),
        peerExit.then(() => {
          throw new Error('PIN peer did not start');
        }),
      ]);
      peerOrigin = message.origin;
      peer.on('message', (message) => process.send?.(message));
    }
    process.send?.({
      origin,
      peerOrigin,
      uuid,
      password,
      current,
      next,
      sibling,
      wrong,
      ownerPin,
      apiKey,
      legacyToken,
      pinOnly: config.jellyfin.pinSignIn,
    });
    let configSave = 0;
    // Mail-flow race gates: the test arms a swallowed findByEmail and a
    // direct user creation so the invite accept path hits the createUser
    // unique-violation catch with a real database.
    let mailRaceArmed = false;
    let mailRaceEmail = null;
    const realFindByEmail = UserRepository.findByEmail.bind(UserRepository);
    UserRepository.findByEmail = async (email) => {
      if (mailRaceArmed && mailRaceEmail && email === mailRaceEmail) {
        process.send?.({ type: 'mail-race-hit' });
        return null;
      }
      return realFindByEmail(email);
    };
    process.on('message', async (command) => {
      if (command?.type === 'arm-mail-race') {
        mailRaceArmed = true;
        mailRaceEmail = command.email;
        process.send?.({ type: 'mail-race-armed' });
      }
      if (command?.type === 'check-memberships') {
        const { syncMemberships } =
          await import('../../src/discord-membership.ts');
        await syncMemberships(true);
        process.send?.('checked');
      }
      if (command?.type === 'count-discord-users') {
        const count = await UserRepository.countDiscordLinked();
        process.send?.({ type: 'discord-user-count', count });
      }
      if (command === 'disarm-mail-race') {
        mailRaceArmed = false;
        mailRaceEmail = null;
        process.send?.({ type: 'mail-race-disarmed' });
      }
      if (command?.type === 'create-user-with-email') {
        try {
          const created = await UserRepository.createUser(
            {
              presets: [],
              checkOwned: true,
              formatter: { id: 'gdrive' },
              sortCriteria: { global: [] },
            },
            command.password,
            command.email
          );
          process.send?.({ type: 'user-created', uuid: created.uuid });
        } catch (error) {
          process.send?.({
            type: 'user-create-failed',
            err: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
    process.on('message', async (command) => {
      if (command?.type === 'create-linked-viewer') {
        try {
          const childPassword = randomBytes(20).toString('hex');
          const { uuid: childUuid } = await UserRepository.createUser(
            {
              presets: [],
              checkOwned: true,
              formatter: { id: 'gdrive' },
              sortCriteria: { global: [] },
            },
            childPassword,
            command.email ?? null,
            {
              skipAddonReachability: true,
              parentUuid: uuid,
              bypassAccessKey: true,
            }
          );
          await ConfigProfileRepository.save(command.name, {
            uuid: childUuid,
            encryptedPassword: encryptString(childPassword).data,
            label: command.name,
          });
          // The linked account's display name, as the Discord and invite
          // flows register it: an alias equal to the profile's owner column.
          const saved = await ConfigProfileRepository.list(command.name);
          const profile = saved.find((p) => p.uuid === childUuid);
          if (profile) {
            await ConfigProfileRepository.update(
              command.name,
              profile.id,
              command.discord
                ? { alias: command.discord.username }
                : { alias: command.name }
            );
          }
          if (command.discord) {
            await UserRepository.setDiscordIdentity(
              childUuid,
              command.discord.id,
              command.discord.username
            );
          }
          const { WatchStateRepository, WatchSessionRepository, getDb, sql } =
            await import('@aiostreams/core');
          const scope = { uuid: childUuid, profile: '' };
          for (let i = 0; i < (command.history ?? 0); i++) {
            const baseId = `tt${String(9_000_000 + i).padStart(7, '0')}`;
            await WatchStateRepository.upsert(
              scope,
              {
                itemKey: 'm|' + baseId,
                kind: 'movie',
                mediaType: 'movie',
                baseId,
              },
              {
                played: true,
                incrementPlayCount: true,
                lastPlayedAt:
                  command.exactSortAt ??
                  Date.now() +
                    (command.ascending ? i : -i) * 60_000 +
                    (command.sortOffset ?? 0),
                snapshot: { name: `Linked Movie ${i}` },
              }
            );
          }
          if (command.session) {
            await WatchSessionRepository.open(scope, 'fixture-session', {
              itemKey: 'm|tt9000999',
              kind: 'movie',
              mediaType: 'movie',
              baseId: 'tt9000999',
              positionMs: 60_000,
              durationMs: 1_800_000,
              paused: false,
              userProfile: null,
              client: 'AIOStreams Web',
              deviceName: 'Fixture TV',
              deviceId: 'fixture-tv',
              appVersion: '1.0.0',
            });
          }
          if (command.disabled) {
            await getDb().exec(
              sql`UPDATE users SET legacy_disabled = 1 WHERE uuid = ${childUuid}`
            );
          }
          process.send?.({
            type: 'linked-created',
            uuid: childUuid,
            password: childPassword,
          });
        } catch (error) {
          process.send?.({
            type: 'linked-create-failed',
            err: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (command?.type === 'seed-remote-watch') {
        try {
          const { WatchSessionRepository, sessionKeyFor, getDb, sql } =
            await import('@aiostreams/core');
          const client = {
            name: command.client ?? 'Fixture',
            deviceId: command.deviceId,
          };
          const key = command.legacy
            ? createHash('sha1')
                .update(`${client.name}|${client.deviceId}`)
                .digest('hex')
                .slice(0, 24)
            : sessionKeyFor(client, command.profile);
          await WatchSessionRepository.open({ uuid, profile: '' }, key, {
            itemKey: 'm|' + (command.baseId ?? 'tt9000998'),
            kind: 'movie',
            mediaType: 'movie',
            baseId: command.baseId ?? 'tt9000998',
            positionMs: command.positionMs,
            durationMs: 120000,
            paused: false,
            userProfile: command.profile,
            client: client.name,
            deviceId: client.deviceId,
            deviceName: command.deviceId,
            appVersion: '1.0',
          });
          if (command.ageMs)
            await getDb()
              .exec(sql`UPDATE watch_sessions SET last_checkin_at = ${Date.now() - command.ageMs}
              WHERE uuid = ${uuid} AND persona = '' AND session_key = ${key}`);
          process.send?.('remote-watch-seeded');
        } catch (error) {
          process.send?.({
            type: 'remote-watch-seed-failed',
            err: error.message,
          });
        }
      }
      if (command?.type === 'advance-remote-watch') {
        try {
          const { checkInWatchSession, closeWatchSession, sessionKeyFor } =
            await import('@aiostreams/core');
          const client = {
            name: command.client ?? 'Fixture',
            deviceId: command.deviceId,
          };
          const context = {
            scope: { uuid, profile: '' },
            user: command.profile,
            client,
            sessionKey: sessionKeyFor(client, command.profile),
          };
          const row = command.stop
            ? await closeWatchSession(context)
            : (
                await checkInWatchSession(context, {
                  positionMs: command.positionMs,
                })
              ).row;
          process.send?.({
            type: 'remote-watch-advanced',
            previous: row?.positionMs ?? null,
          });
        } catch (error) {
          process.send?.({
            type: 'remote-watch-advance-failed',
            err: error.message,
          });
        }
      }
      if (command?.type === 'sweep-remote-watch') {
        const {
          sweepIdleWatchSessions,
          WatchSessionRepository,
          WatchStateRepository,
          PlaybackHandoffRepository,
          getDb,
          sql,
          checkInWatchSession,
          sessionKeyFor,
          getWatchStateProvider,
          flushWatchState,
        } = await import('@aiostreams/core');
        const provider = getWatchStateProvider();
        const originalClaim = WatchSessionRepository.claimIdle;
        const originalRecord = provider.record;
        const originalUpsert = WatchStateRepository.upsert;
        let stopCalls = 0;
        // A real DB sink/queue, but no external service or delivery worker.
        const sink = command.fakeSink
          ? await PlaybackHandoffRepository.ensureSink(
              { uuid, profile: '' },
              {
                addonInstanceId: 'fixture-sink-' + command.fakeSink,
                addonName: 'Fixture stop sink',
                baseUrl: 'http://127.0.0.1:1/' + command.fakeSink,
                events: ['stop'],
                types: ['movie'],
                idPrefixes: [command.fakeSink],
              }
            )
          : null;
        if (command.newerPersisted) {
          // Simulate another replica committing newer progress after
          // stopPatch's read but before the timed stop's guarded write.
          WatchStateRepository.upsert = async (
            scope,
            identity,
            patch,
            opts
          ) => {
            await originalUpsert.call(WatchStateRepository, scope, identity, {
              ...patch,
              positionMs: command.newerPersisted,
              lastPlayedAt: Date.now(),
            });
            return originalUpsert.call(
              WatchStateRepository,
              scope,
              identity,
              patch,
              opts
            );
          };
        }
        if (command.newerPendingAtWrite) {
          let injected = false;
          WatchStateRepository.upsert = async (
            scope,
            identity,
            patch,
            opts
          ) => {
            if (!injected) {
              injected = true;
              // The timed stop passed its pending check but has not yet
              // completed the database write. A new tick wins the report.
              await originalRecord.call(provider, scope, {
                type: 'progress',
                identity,
                at: Date.now(),
                positionMs: command.newerPendingAtWrite,
                durationMs: patch.durationMs,
              });
            }
            return originalUpsert.call(
              WatchStateRepository,
              scope,
              identity,
              patch,
              opts
            );
          };
        }
        // Mutate the real SQLite row immediately before the compare-and-set.
        // The sweep has already selected the snapshot and read duplicate keys.
        if (command.race) {
          WatchSessionRepository.claimIdle = async (snapshot, at) => {
            if (snapshot.deviceId === command.deviceId) {
              const scope = { uuid, profile: '' };
              if (command.race === 'adopt') {
                const client = {
                  name: snapshot.client,
                  deviceId: command.deviceId,
                };
                await checkInWatchSession(
                  {
                    scope,
                    user: snapshot.userProfile ?? snapshot.profile,
                    client,
                    sessionKey: sessionKeyFor(
                      client,
                      snapshot.userProfile ?? snapshot.profile
                    ),
                  },
                  { positionMs: command.positionMs }
                );
              } else {
                await WatchSessionRepository.checkIn(
                  scope,
                  snapshot.sessionKey,
                  Date.now(),
                  {
                    positionMs: command.positionMs,
                  }
                );
              }
            }
            return originalClaim.call(WatchSessionRepository, snapshot, at);
          };
        }
        provider.record = async function (scope, event) {
          if (event.type === 'stop') {
            stopCalls++;
            if (command.failRecord)
              throw new Error('fixture failed history write');
            if (command.equalHistory) {
              // The previous durable row has precisely the timestamp the
              // idle snapshot carries; it is not evidence that stop applied.
              await originalUpsert.call(
                WatchStateRepository,
                scope,
                event.identity,
                {
                  positionMs: event.positionMs,
                  durationMs: event.durationMs,
                  lastPlayedAt: event.at,
                }
              );
            }
            if (command.newerPending) {
              await originalRecord.call(this, scope, {
                type: 'progress',
                identity: event.identity,
                at: Date.now(),
                positionMs: command.newerPending,
                durationMs: event.durationMs,
              });
            }
          }
          return originalRecord.call(this, scope, event);
        };
        try {
          const result = await sweepIdleWatchSessions();
          if (command.newerPending || command.newerPendingAtWrite)
            await flushWatchState();
          process.send?.({
            type: 'remote-watch-swept',
            ...result,
            stopCalls,
            ...(sink
              ? {
                  queuedStops: await getDb().count(sql`SELECT COUNT(*) AS n
                    FROM watch_deliveries
                    WHERE sink_id = ${sink.id} AND event = 'stop'`),
                }
              : {}),
          });
        } finally {
          WatchSessionRepository.claimIdle = originalClaim;
          WatchStateRepository.upsert = originalUpsert;
          provider.record = originalRecord;
        }
      }
      if (command?.type === 'inspect-remote-history') {
        const { WatchStateRepository } = await import('@aiostreams/core');
        const row = await WatchStateRepository.get(
          { uuid, profile: '' },
          'm|' + command.baseId
        );
        process.send?.({
          type: 'remote-history',
          positionMs: row?.positionMs ?? null,
          lastPlayedAt: row?.lastPlayedAt ?? null,
        });
      }
      if (command?.type === 'inspect-remote-watch') {
        const { WatchSessionRepository } = await import('@aiostreams/core');
        const rows = await WatchSessionRepository.listForUuid(uuid, 50);
        process.send?.({
          type: 'remote-watch-rows',
          rows: rows.map((r) => ({
            client: r.client,
            deviceId: r.deviceId,
            profile: r.userProfile,
            positionMs: r.positionMs,
            endedAt: r.endedAt,
            key: r.sessionKey,
            lastCheckinAt: r.lastCheckinAt,
          })),
        });
      }
      if (command?.type === 'seed-watch-history') {
        try {
          const { WatchStateRepository } = await import('@aiostreams/core');
          const scope = {
            uuid: command.uuid ?? uuid,
            profile: command.profile ?? '',
          };
          for (let i = 0; i < command.count; i++) {
            const baseId = `tt${String(
              9_100_000 + (command.baseOffset ?? 0) + i
            ).padStart(7, '0')}`;
            await WatchStateRepository.upsert(
              scope,
              {
                itemKey: 'm|' + baseId,
                kind: 'movie',
                mediaType: 'movie',
                baseId,
              },
              {
                played: true,
                incrementPlayCount: true,
                lastPlayedAt:
                  command.exactSortAt ??
                  Date.now() +
                    (command.ascending ? i : -i) * 60_000 +
                    (command.sortOffset ?? 0),
                snapshot: { name: `Owner Movie ${i}` },
              }
            );
          }
          process.send?.({ type: 'history-seeded' });
        } catch (error) {
          process.send?.({
            type: 'history-seed-failed',
            err: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (command === 'stop') process.disconnect();
      if (
        command?.type === 'hold-config-reads' ||
        command === 'release-config-read'
      )
        peer?.send(command);
      if (
        process.argv.includes('--private-media') &&
        command?.type === 'fixture-worker-header'
      ) {
        // Test IPC only; the real fixture's own owner, profile and fixed MP4.
        const { readToken } = await import('@aiostreams/core');
        const { privateMediaActor, workerMediaHeader } =
          await import('../../src/routes/jellyfin/venaryo-private-media-grants.ts');
        const claim = readToken(command.token);
        if (claim?.u !== uuid || claim?.k !== 'viewer')
          throw new Error('Unexpected fixture identity');
        const account = await UserRepository.getUserWithAuthorizationRevision(
          uuid,
          password,
          'viewer',
          claim.l
        );
        const actor = privateMediaActor(
          {
            uuid,
            profile: { id: 'viewer' },
            token: command.token,
            apiKey: null,
          },
          account.revision
        );
        process.send?.({
          header: workerMediaHeader(
            '/af/r/' + '5'.padStart(32, '0') + '.mp4',
            actor
          ),
        });
      }
      if (command === 'bump-config') {
        const saved = await UserRepository.getRawUser(uuid, password);
        saved.addonName = `Concurrent preference ${++configSave}`;
        await UserRepository.updateUser(uuid, password, saved);
        process.send?.('config-bumped');
      }
      if (command === 'remove-open') {
        const saved = await UserRepository.getRawUser(uuid, password);
        saved.profiles = saved.profiles.filter((p) => p.id !== 'open');
        await UserRepository.updateUser(uuid, password, saved);
        process.send?.('removed');
      }
    });
  }
  await once(process, 'disconnect');
} finally {
  if (peer?.connected) peer.disconnect();
  await peerExit;
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await closeDb();
  if (directory) await rm(directory, { recursive: true, force: true });
}
process.exit(0);
