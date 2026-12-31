import { forget } from './session.ts';

chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'lock') void forget(); });
