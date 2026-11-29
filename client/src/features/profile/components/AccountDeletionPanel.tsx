import React, { useState } from 'react';
import { User } from '../../auth/types/auth.types.js';
import { accountDeletionApi, AccountDeletionResult } from '../api/accountDeletionApi.js';

export function AccountDeletionPanel({ user, onDeleted }: { user: User; onDeleted: (result: AccountDeletionResult) => void }) {
  const [open, setOpen] = useState(Boolean(user.deletionReady || user.accountDeletionPending));
  const [confirmation, setConfirmation] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(!user.deletionReady);
  const [error, setError] = useState('');
  const verified = user.deletionReady && !needsVerification;
  const verify = async (provider: 'google' | 'github') => {
    setBusy(true); setError('');
    try { window.location.assign(await accountDeletionApi.reauthenticate(provider)); }
    catch (value) { setError(value instanceof Error ? value.message : 'Verification failed.'); setBusy(false); }
  };
  return <section className="account-deletion" aria-labelledby="account-delete-title">
    <h3 id="account-delete-title">Delete account permanently</h3>
    <p>Remove your ApplyTrack profile, saved jobs, applications, timelines, follow-up logs, subscriptions, usage records and saved credentials.</p>
    {!open ? <button type="button" onClick={() => setOpen(true)}>Delete account permanently</button> : <>
      <p><strong>{user.email}</strong></p>
      {user.accountDeletionPending && <p role="status">Cleanup needs to finish. Verify your linked account again to resume. Other account actions are blocked.</p>}
      <p>This cannot be undone. The current device’s cache and saved AI key will be cleared. Other devices may retain local copies until they reconnect; downloaded exports remain on your devices. Backups follow their retention period.</p>
      {!verified ? <>
        <p>First verify the same linked account. Returning from verification will not delete anything automatically.</p>
        {(user.googleId || user.hasGoogleLinked) && <button type="button" disabled={busy} onClick={() => { void verify('google'); }}>Verify with Google</button>}
        {user.hasGithubLinked && <button type="button" disabled={busy} onClick={() => { void verify('github'); }}>Verify with GitHub</button>}
      </> : <>
        <p>Account verified. Confirmation expires after five minutes.</p>
        <label>Type your account email<input autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label>Type DELETE<input autoComplete="off" value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
        <button type="button" disabled={busy || confirmation !== 'DELETE' || email.trim().toLowerCase() !== user.email.toLowerCase()}
          onClick={() => { setBusy(true); setError(''); void accountDeletionApi.deleteAccount(user.id, email, confirmation)
            .then(onDeleted).catch(value => { setError(value instanceof Error ? value.message : 'Deletion did not finish.'); setNeedsVerification(true); setBusy(false); }); }}>
          {busy ? 'Deleting your account…' : 'Confirm permanent deletion'}
        </button>
      </>}
      {!user.accountDeletionPending && <button type="button" disabled={busy} onClick={() => { setOpen(false); setEmail(''); setConfirmation(''); }}>Cancel</button>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
