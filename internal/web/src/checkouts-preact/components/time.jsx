import { useLayoutEffect, useState } from 'preact/hooks';
import { subscribeClock } from '../clock.js';
import {
  formatHeaderTime,
  formatMinutesAgo,
  getMinutesAgoFromTimestamp,
  getTimePillClassFromMinutes
} from '../lib/time.js';

export function TimeLabel({ baseClass, childId, checkedOutAtMs, confirmed }) {
  const [minutes, setMinutes] = useState(() =>
    getMinutesAgoFromTimestamp(checkedOutAtMs, Date.now())
  );

  useLayoutEffect(() => {
    const update = () =>
      setMinutes(getMinutesAgoFromTimestamp(checkedOutAtMs, Date.now()));
    update();
    return subscribeClock(update);
  }, [checkedOutAtMs]);

  const pillClass = getTimePillClassFromMinutes(
    checkedOutAtMs,
    confirmed,
    minutes
  );

  return (
    <div class={`${baseClass} ${pillClass}`} data-child-id={childId}>
      {formatMinutesAgo(minutes)}
    </div>
  );
}

export function HeaderTime() {
  const [text, setText] = useState(() => formatHeaderTime(Date.now()));

  useLayoutEffect(() => {
    const update = () => {
      const next = formatHeaderTime(Date.now());
      setText((previous) => (previous === next ? previous : next));
    };
    update();
    return subscribeClock(update);
  }, []);

  return text;
}
