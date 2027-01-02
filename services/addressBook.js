const { Types } = require('mongoose');
const labels = ['Home', 'Work', 'Other'];
const text = (s) =>
  typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : '';
const zone = /^(nims|achrol|talamod)$/i;
function normalize(a) {
  const parts = text(a.street)
    .split(/\s*,\s*/)
    .filter(Boolean);
  const suffix = parts.length > 1 && zone.test(parts.at(-1)) ? parts.pop() : '';
  const area =
    [a.area, suffix, a.city].map(text).find((v) => zone.test(v)) || '';
  const street = parts.join(', ');
  return {
    street,
    area,
    key: [street, area || a.city, a.pincode]
      .map((v) => text(v).toLowerCase())
      .join('|'),
  };
}

// The address book is a convenience after checkout. Compare the original array
// before writing so concurrent orders cannot append duplicate locations.
async function remember(User, userId, address, phone, requested) {
  if (!userId || !address?.street) return;
  const info = normalize(address);
  if (!info.street) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const user = await User.collection.findOne(
      { _id: new Types.ObjectId(String(userId)) },
      { projection: { addresses: 1 } },
    );
    if (!user) return;
    const rows = user.addresses || [];
    const match = rows.findIndex((a) => normalize(a).key === info.key);
    const explicit = labels.includes(requested);
    const label = explicit
      ? requested
      : rows[match]?.label ||
        labels.find((l) => !rows.some((a) => a.label === l));
    if (!label) return;
    const preferred = rows.findIndex((a) => a.label === label && a.isDefault);
    const slot =
      preferred >= 0 ? preferred : rows.findIndex((a) => a.label === label);
    // A saved place keeps its category if another address occupies the requested slot.
    const index = match >= 0 ? match : slot;
    const prev = rows[index];
    const saved = {
      ...(match >= 0 ? prev : {}),
      _id: prev?._id || new Types.ObjectId(),
      label: match >= 0 && slot >= 0 && slot !== match ? prev.label : label,
      street: info.street,
      area: info.area,
      city: info.area ? 'Jaipur' : text(address.city) || 'Jaipur',
      pincode: text(address.pincode) || '303002',
      country: text(address.country) || prev?.country || 'India',
      isDefault: prev?.isDefault || !rows.length,
    };
    if (text(address.state)) saved.state = text(address.state);
    if (/^\d{10}$/.test(text(phone))) saved.phone = text(phone);
    const link = text(address.locationLink);
    if (
      link.length <= 500 &&
      (/^https:\/\/(www\.)?google\.com\/maps[/?]/i.test(link) ||
        /^https:\/\/maps\.google\.com\/\?q=[0-9.,-]+$/i.test(link))
    )
      saved.locationLink = link;
    const updated = rows.slice();
    if (index < 0) updated.push(saved);
    else updated[index] = saved;
    const result = await User.collection.updateOne(
      { _id: user._id, addresses: user.addresses ?? { $exists: false } },
      { $set: { addresses: updated } },
    );
    if (result.matchedCount) return;
  }
  throw Error('Concurrent address edit');
}
exports.remember = (...args) =>
  remember(...args).catch(() => console.warn('Address book update failed'));
