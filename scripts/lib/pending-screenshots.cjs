const {execFileSync} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const notices = {
  waiting: 'waiting for verified transfer confirmation',
  retry: 'automatic retries are scheduled',
  accepted: 'pending notice accepted by',
};

function observedStatus(text) {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ');
  const matches = Object.keys(notices).filter(key => normalized.includes(notices[key]));
  return matches.length === 1 ? matches[0] : 'unverified';
}

function checkPendingScreenshots(directory) {
  const screenshots = Object.keys(notices).map((expected, i) => {
    const file = `pending-${i + 1}-${expected}.png`;
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, file))).digest('hex');
    return {file, expected, sha256};
  });
  const texts = JSON.parse(execFileSync('/usr/bin/swift', [
    path.join(__dirname, 'pending-screenshot-text.swift'),
    ...screenshots.map(item => path.join(directory, item.file)),
  ], {encoding: 'utf8', timeout: 120000}));
  screenshots.forEach((item, i) => {item.observed = observedStatus(texts[i]);});
  return {screenshots, visualSequencePassed: screenshots.every(item => item.expected === item.observed)};
}

module.exports = {checkPendingScreenshots, observedStatus};
