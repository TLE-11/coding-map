// 教学示例。同一本书的两份副本，时间单位为小时。
function reserve(available, hour) {
  if (available < 1) throw new RangeError('没有可借的副本');
  return { available: available - 1, deadline: hour + 24, status: '待取' };
}

function collect(hold, hour) {
  if (!pending(hold)) return hold;
  return isExpired(hold, hour) ? release(hold) : borrow(hold);
}

function pending(hold) {
  return hold.status === '待取';
}

function isExpired(hold, hour) {
  return hour >= hold.deadline;
}

function borrow(hold) {
  return { ...hold, status: '已借出' };
}

function release(hold) {
  return { ...hold, available: hold.available + 1, status: '已到期' };
}

module.exports = { reserve, collect };

if (require.main === module) {
  const hold = reserve(2, 0);
  console.log('预约时', hold);
  console.log('23 小时后到馆', collect(hold, 23));
  console.log('24 小时后到馆', collect(hold, 24));
}
