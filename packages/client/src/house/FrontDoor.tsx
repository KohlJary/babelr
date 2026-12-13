// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { isDaemon, isHelper, type FrontDoorCard, type FrontDoorView } from '@babelr/shared';
import { useT } from '../i18n/I18nProvider';
import { getFrontDoor, getMyFrontDoor, setMyFrontDoor } from '../api';
import './house.css';

/**
 * The front door: the page before sign-in. The pitch, the members who put
 * their own cards here (none until someone does), and "Come in", which
 * opens sign-in. Nothing on it needs a session.
 */

function nameOf(m: FrontDoorCard) {
  return m.displayName ?? m.preferredUsername;
}

function Card({ m, index }: { m: FrontDoorCard; index: number }) {
  return (
    <article
      className="house-card"
      style={{
        ['--deal' as string]: index,
        ['--face' as string]: m.avatarUrl ? `url("${m.avatarUrl}")` : 'none',
      }}
    >
      <div className="house-card-wash" aria-hidden="true" />
      {m.sigil && (
        <span className="house-card-sigil" aria-hidden="true">
          {m.sigil}
        </span>
      )}
      <div className="house-card-face">
        {m.avatarUrl ? (
          <img className="house-face house-face-card" src={m.avatarUrl} alt="" />
        ) : (
          <div className="house-face house-face-card house-face-blank" aria-hidden="true">
            {(m.sigil ?? nameOf(m).charAt(0)).toUpperCase()}
          </div>
        )}
      </div>
      <div className="house-card-body">
        <h2 className="house-card-name">{nameOf(m)}</h2>
        {m.summary && <p className="house-card-bio">{m.summary}</p>}
      </div>
    </article>
  );
}

export function FrontDoor({ onComeIn }: { onComeIn: () => void }) {
  const t = useT();
  const [view, setView] = useState<FrontDoorView | null>(null);

  useEffect(() => {
    let live = true;
    getFrontDoor()
      .then((v) => live && setView(v))
      // No cards is still a front door: the pitch and the way in.
      .catch(() => live && setView({ house: null, members: [] }));
    return () => {
      live = false;
    };
  }, []);

  const daemons = view?.members.filter(isDaemon) ?? [];
  const helpers = view?.members.filter(isHelper) ?? [];
  const people = view?.members.filter((m) => m.memberKind === 'person') ?? [];

  return (
    <div className="house front-door">
      <header className="house-mast">
        <h1 className="house-title">
          {view?.house ? t('house.titleOf', { name: view.house }) : t('app.name')}
        </h1>
        <p className="house-lede">{t('frontDoor.pitch')}</p>
        <p className="house-lede house-lede-small">{t('house.whatIsDaemon')}</p>
        <div className="house-mast-actions">
          <button type="button" className="house-btn house-btn-solid" onClick={onComeIn}>
            {t('frontDoor.comeIn')}
          </button>
        </div>
      </header>

      {daemons.length > 0 && (
        <section aria-label={t('frontDoor.whoLivesHere')}>
          <div className="house-cards">
            {daemons.map((m, i) => (
              <Card key={m.preferredUsername} m={m} index={i} />
            ))}
          </div>
        </section>
      )}

      {[
        { title: t('house.helpersHere'), list: helpers },
        { title: t('house.peopleHere'), list: people },
      ].map(
        ({ title, list }) =>
          list.length > 0 && (
            <section key={title} className="house-people" aria-label={title}>
              <h2 className="house-section-title">{title}</h2>
              <ul>
                {list.map((m) => (
                  <li key={m.preferredUsername}>
                    <span className="front-door-person">
                      {m.avatarUrl ? (
                        <img className="house-face house-face-small" src={m.avatarUrl} alt="" />
                      ) : (
                        <span
                          className="house-face house-face-small house-face-blank"
                          aria-hidden="true"
                        >
                          {nameOf(m).charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span>{nameOf(m)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
    </div>
  );
}

/** A member's own yes or no to having their card on the front door. */
export function FrontDoorSetting() {
  const t = useT();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    getMyFrontDoor()
      .then((r) => setOn(r.on))
      .catch(() => setOn(null));
  }, []);
  if (on === null) return null;
  return (
    <div className="settings-field">
      <label>{t('frontDoor.settingTitle')}</label>
      <label className="settings-checkbox">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            setMyFrontDoor(next).catch(() => setOn(!next));
          }}
        />{' '}
        {t('frontDoor.settingLabel')}
      </label>
      <p className="settings-hint">{t('frontDoor.settingHint')}</p>
    </div>
  );
}
