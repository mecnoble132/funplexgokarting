// Does a ride starting at any of these times clash with a booked slot or a
// staff block? Compares time ranges, because packages have different lengths.

const toMins = time => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

export function overlapsAny(starts, duration, slots, blocks) {
  const taken = [
    ...slots.map(s => [toMins(s.time), toMins(s.time) + (s.duration || 15)]),
    ...blocks.map(b => [toMins(b.startTime || '10:00'), toMins(b.endTime || '22:00')])
  ];
  return starts.some(time => {
    const from = toMins(time);
    return taken.some(([start, end]) => from < end && start < from + duration);
  });
}
