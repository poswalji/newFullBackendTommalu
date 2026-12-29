// Delivery service compares UTC day boundaries for the Indian calendar date.
const DAY = 86400000;
const today = () => Math.floor((Date.now() + 19800000) / DAY) * DAY;
const day = date => Math.floor(new Date(date).getTime() / DAY) * DAY;
function period(duration, previousEnd, earliest = today()) {
    if (!Number.isInteger(duration) || duration < 1 || duration > 365) throw Error('Invalid duration');
    const start = Math.max(day(earliest), previousEnd ? day(previousEnd) + DAY : 0);
    return { startDate: new Date(start), endDate: new Date(start + duration * DAY - 1) };
}
module.exports = { DAY, day, today, period };
