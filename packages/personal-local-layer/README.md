# Personal Local Layer

The generic public Hub code uses this package to create and manage a separate per-install profile/state root and a registry for local-only extensions. It is application code in the public product; the files it manages belong to one installation and are never part of the public source checkout.

## Scope

- Creates an empty profile, a bounded JSON state document and a private-plugin registry under a Host-supplied absolute local path.
- Supports a narrow settings surface (theme and locale) and bounded JSON state values.
- Rejects secret-shaped state keys/values, malformed records, accessors, custom prototypes, oversized documents and symbolic-link/reparse-point path components visible through Node's lstat.
- Registers private plugin manifests from plugins/<id>/manifest.json, and verifies a regular entrypoint file exists within that plugin folder.
- Stores requested and granted capability sets separately. Grants can only be made from the fixed read-only capability vocabulary; an enabled preference requires all requested capabilities to be granted.
- Keeps private plugin source files in the local profile root. No private plugin source is copied into or packaged with the public repository.

## Deliberate non-goals

This package does not load, import, evaluate, execute, sandbox, install dependencies for or update private plugin code. enabled records the user's local activation preference only; it is not proof that a plugin runtime exists or that an OS permission is enforced. isPluginCapabilityGranted is a metadata decision helper, not a complete runtime authorization boundary. The future plugin host must enforce actor, task, workspace, resource, action and expiry boundaries on every operation.

No write, execute, process, network, secret, browser, approval, model, task-resume or worker capability is available in this package. The current capability vocabulary contains only six read-only views. The Hub must still authorize every API read independently.

## Data layout

When created with a Host-owned root, the package initializes:

- profile/profile.json — random profile ID, timestamps and basic display preferences.
- profile/state.json — revisioned bounded JSON values for non-secret installation preferences.
- plugins/registry.json — private extension metadata, requested/granted read capabilities and local enabled preference.
- plugins/<plugin-id>/ — local private extension folder; it is not enumerated for auto-discovery and its code is not executed.

The root must be selected by the Host and must already be protected by the installation's data-root ACL/path lease. Do not pass an untrusted, network, shared or public source-checkout path.

## Basic usage

~~~js
const { createPersonalLocalLayer } =
  require('@oblivion-control-hub/personal-local-layer');

const layer = createPersonalLocalLayer({
  root: path.join(hostDataRoot, 'personal-local-layer')
});

layer.updateSettings({ theme: 'dark', locale: 'fa' });
layer.setState('command-deck.last-view', 'overview');
~~~

To register a private plugin, create its directory under layer.pluginDirectory(id) and provide manifest.json plus the declared entrypoint. A v1 manifest has exactly these fields:

~~~json
{
  "schemaVersion": 1,
  "id": "my-local-widget",
  "name": "My Local Widget",
  "version": "1.0.0",
  "entrypoint": "index.cjs",
  "capabilities": ["hub.read.projects"]
}
~~~

Registration does not run index.cjs. Grant capabilities explicitly and separately:

~~~js
layer.registerPrivatePlugin('my-local-widget');
layer.grantPluginCapabilities('my-local-widget', ['hub.read.projects']);
layer.setPluginEnabled('my-local-widget', true);
~~~

## Durability and trust boundary

JSON changes use a temporary file created exclusively, flush the file handle, then rename it into place. A package call is synchronous and intended for the single Host process; it does not coordinate multiple writers, provide a cross-process lock, authenticate local files against a same-user writer, or establish sudden-power-loss guarantees for parent-directory metadata. The Windows Host is responsible for a protected data root, single-instance admission, backup/restore and startup validation.

The package refuses visible symlinks/non-regular file substitutions during its path checks, but the checks are point-in-time and do not eliminate races against another process running with the same user's permissions. Host path leases, ACLs and operation-specific file identity checks remain separate responsibilities.

## Compatibility and license

Node.js 22 or later. No runtime npm dependencies. Apache-2.0.
