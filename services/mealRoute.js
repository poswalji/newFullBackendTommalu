const clean = value => String(value || '').trim().replace(/[,\s]+/g,' ').trim().toLowerCase();
const finished = new Set(['delivered','failed','cancelled','skipped','rejected','payment_failed','refund_completed','refund_initiated']);
const priority = row => row.deliverySequence > 0 ? row.deliverySequence : Infinity;

// Both endpoints use the same area, shift and physical stop boundaries.
// Orders always keep their own IDs, cash, status and proof of delivery.
function mealRoute(rows) {
  const areas = new Map(), routes = new Map();
  for (const row of rows) {
    const area = clean(row.area) || 'area not assigned';
    if (!areas.has(area)) areas.set(area, String(row.area || '').trim() || 'Area Not Assigned');
    row.area = areas.get(area);
    const scope = JSON.stringify([area,row.timeSlot]);
    if (!routes.has(scope)) routes.set(scope,new Map());
    const stops = routes.get(scope);
    const address = row.deliveryAddress || row.address || {};
    const street = clean(address.street);
    const key = street && street !== area && street !== clean(address.city)
      ? JSON.stringify([street,clean(address.landmark),clean(address.city || 'Jaipur'),clean(address.pincode)])
      : row.id;
    if (!stops.has(key)) stops.set(key,[]);
    stops.get(key).push(row);
  }
  const compare = (a,b) => Number(finished.has(String(a.status).toLowerCase())) - Number(finished.has(String(b.status).toLowerCase()))
    || priority(a)-priority(b) || waypoint(a)-waypoint(b)
    || clean((a.deliveryAddress || a.address)?.street).localeCompare(clean((b.deliveryAddress || b.address)?.street))
    || String(a.id).localeCompare(String(b.id));
  const result = [];
  for (const stops of routes.values()) {
    const groups = [...stops.values()].map(group=>group.sort(compare)).sort((a,b)=>compare(a[0],b[0]));
    groups.forEach((group,index)=>{
      for (const row of group) {
        row.stopNumber = index+1;
        row.stopLabel = row.routePriority = 'Stop #'+row.stopNumber;
        result.push(row);
      }
    });
  }
  return result.sort((a,b)=>String(a.area).localeCompare(b.area) ||
    ['lunch','dinner','any'].indexOf(a.timeSlot)-['lunch','dinner','any'].indexOf(b.timeSlot));
}
module.exports = mealRoute;

function waypoint(item) {
  const address = item.deliveryAddress || item.address;
        const fullAddress = [
            address?.street || '',
            address?.landmark || '',
            address?.city || '',
            item.area || ''
        ].join(' ').toLowerCase();

        // 2. NIMS and Delhi Highway Route Sequence (From Highway into Campus):
        // Waypoint 1: Chandwaji, Achrol Cut, Highway junctions (Highway Entrance - First on the road)
        if (fullAddress.includes('chandwaji') || fullAddress.includes('delhi highway') || fullAddress.includes('achrol cut') || fullAddress.includes('highway') || fullAddress.includes('nh 11') || fullAddress.includes('nh-11') || fullAddress.includes('nh 48') || fullAddress.includes('nh-48')) {
            return 100;
        }
        // Waypoint 2: Shobha Nagar / Outer approach
        if (fullAddress.includes('shobha nagar') || fullAddress.includes('outer') || fullAddress.includes('bypass') || fullAddress.includes('service lane')) {
            return 200;
        }
        // Waypoint 3: NIMS Main Entrance / Gate 1 / Gate 2 / Security Desk / Guard Room / Reception
        if (fullAddress.includes('main gate') || fullAddress.includes('gate 1') || fullAddress.includes('gate 2') || fullAddress.includes('gate no') || fullAddress.includes('security') || fullAddress.includes('guard') || fullAddress.includes('front gate') || fullAddress.includes('entrance') || fullAddress.includes('reception')) {
            return 300;
        }
        // Waypoint 4: Front Campus: Boys Hostels, Engineering Block, Law, Management, Pharmacy
        if (fullAddress.includes('boys hostel') || fullAddress.includes('bh1') || fullAddress.includes('bh2') || fullAddress.includes('bh3') || fullAddress.includes('bh4') || fullAddress.includes('hostel 1') || fullAddress.includes('hostel 2') || fullAddress.includes('engineering') || fullAddress.includes('b.tech') || fullAddress.includes('pharmacy') || fullAddress.includes('law') || fullAddress.includes('management') || fullAddress.includes('polytechnic')) {
            return 400;
        }
        // Waypoint 5: Central Campus Academic, Library, Admin Block, Canteen
        if (fullAddress.includes('academic') || fullAddress.includes('library') || fullAddress.includes('admin block') || fullAddress.includes('auditorium') || fullAddress.includes('central') || fullAddress.includes('canteen') || fullAddress.includes('cafeteria')) {
            return 500;
        }
        // Waypoint 6: Medical College, NIMS Hospital, Dental, OPD, Nursing, Trauma Center
        if (fullAddress.includes('hospital') || fullAddress.includes('opd') || fullAddress.includes('medical college') || fullAddress.includes('dental') || fullAddress.includes('mbbs') || fullAddress.includes('emergency') || fullAddress.includes('trauma') || fullAddress.includes('nursing') || fullAddress.includes('ward') || fullAddress.includes('patient') || fullAddress.includes('doctor')) {
            return 600;
        }
        // Waypoint 7: Girls Hostels (Inner campus)
        if (fullAddress.includes('girls hostel') || fullAddress.includes('gh1') || fullAddress.includes('gh2') || fullAddress.includes('gh3') || fullAddress.includes('gh4') || fullAddress.includes('hostel 3') || fullAddress.includes('hostel 4') || fullAddress.includes('nursing hostel') || fullAddress.includes('medical hostel')) {
            return 700;
        }
        // Waypoint 8: Inner campus Staff Quarters, Faculty Residences, Doctors Colony, Shishwar
        if (fullAddress.includes('staff quarter') || fullAddress.includes('staff') || fullAddress.includes('doctor quarter') || fullAddress.includes('faculty') || fullAddress.includes('residence') || fullAddress.includes('prof') || fullAddress.includes('shishwar') || fullAddress.includes('flats') || fullAddress.includes('rear gate')) {
            return 800;
        }

        // Default neutral middle score for unspecified locations
        return 550;
}
