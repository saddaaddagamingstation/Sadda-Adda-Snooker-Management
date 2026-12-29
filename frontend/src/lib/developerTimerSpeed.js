let timerSpeed = 1;
const listeners = new Set();

export function getDeveloperTimerSpeed() { return timerSpeed; }
export function setDeveloperTimerSpeed(nextSpeed) {
  const parsed = Number(nextSpeed);
  timerSpeed = parsed === 30 || parsed === 100 ? parsed : 1;
  listeners.forEach((listener) => listener());
}
export function subscribeDeveloperTimerSpeed(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
