import React from 'react';
import { ArrowUpRight, Github, Mail } from 'lucide-react';
import type { User } from '../../auth/types/auth.types.js';

export function ProfileIdentity({ user, onConnections }: { user: User; onConnections: () => void }) {
  const name = user.fullName?.trim() || 'Your profile';
  const initials = (user.fullName?.trim() || user.email).split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <section className="profile-identity" aria-label="Account overview">
    <div className="profile-identity-avatar" aria-hidden="true">
      <span>{initials}</span>
      {user.avatarUrl && <img key={user.avatarUrl} src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />}
    </div>
    <div className="profile-identity-details">
      <h2>{name}</h2><p>{user.email}</p>
      <div className="profile-identity-badges">
        <span data-connected={Boolean(user.hasGoogleLinked && !user.gmailNeedsReconnect)}><Mail size={12} />{user.gmailNeedsReconnect ? 'Reconnect Gmail' : user.hasGoogleLinked ? 'Gmail connected' : 'Gmail not connected'}</span>
        {user.hasGithubLinked && <span data-connected="true"><Github size={12} />GitHub linked</span>}
        {user.accountDeletionPending && <span>Deletion pending</span>}
      </div>
    </div>
    {!user.accountDeletionPending && <button type="button" className="profile-manage-connections" onClick={onConnections} aria-label="Manage connected accounts"><ArrowUpRight size={17} /></button>}
  </section>;
}
