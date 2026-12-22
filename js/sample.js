/* 示例行程：拉斯维加斯出发的美西国家公园环线。地点都是公开景点，坐标是大致位置。 */
window.TP = window.TP || {};
(function (TP) {
  const E = TP.Engine;
  const H = (h, m) => h * 60 + (m || 0);
  TP.SAMPLE_VERSION = 4;

  TP.sampleTrip = () => {
    const S = (name, lat, lng, o) => E.newStop(Object.assign({ name, lat, lng }, o || {}));
    const LAS = [36.084, -115.1537];
    const y = new Date().getFullYear() + 1;
    return {
      id: TP.U.uid(),
      name: '示例：美西国家公园环线',
      sample: TP.SAMPLE_VERSION,
      startDate: y + '-05-10',
      settings: Object.assign(E.defaults(), { tz: 'America/Denver', units: 'mi' }),
      dayOv: { 2: { start: H(6) } },
      stops: [
        // Day1
        S('Harry Reid International Airport (LAS)', ...LAS, { type: 'transport', fixed: H(10), dur: 60, notes: '取车' }),
        S('Valley of Fire State Park', 36.4313, -114.5147, { type: 'sight', dur: H(2), notes: '红色砂岩，Fire Wave 步道很短' }),
        S('Springdale, Utah', 37.1889, -112.9986, { type: 'lodging' }),
        // Day2
        S('Zion Canyon Visitor Center', 37.2002, -112.9871, { type: 'sight', dur: 30, notes: '换乘景区班车' }),
        S('Riverside Walk · The Narrows', 37.2852, -112.9477, { type: 'hike', dur: H(4), rating: 5, notes: '蹚水走窄峡，出发前看水流和天气' }),
        S('Bryce Canyon City, Utah', 37.6742, -112.1566, { type: 'lodging' }),
        // Day3
        S('Sunrise Point, Bryce Canyon', 37.6283, -112.1626, { type: 'view', fixed: H(6, 15), dur: 45, notes: '看日出' }),
        S("Navajo Loop & Queen's Garden Trail", 37.6232, -112.166, { type: 'hike', dur: H(2, 30), rating: 5 }),
        S('Capitol Reef Visitor Center', 38.2914, -111.2618, { type: 'sight', dur: H(1) }),
        S('Moab, Utah', 38.5733, -109.5498, { type: 'lodging' }),
        // Day4
        S('Delicate Arch Trailhead', 38.7356, -109.5207, { type: 'hike', dur: H(3), rating: 5, notes: '来回 3 英里，下午光线好' }),
        S('Mesa Arch, Canyonlands', 38.389, -109.8681, { type: 'view', dur: H(1) }),
        S('Moab, Utah', 38.5733, -109.5498, { type: 'lodging' }),
        // Day5
        S('Monument Valley Visitor Center', 36.9837, -110.1123, { type: 'sight', dur: H(2) }),
        S('Horseshoe Bend', 36.8791, -111.5104, { type: 'view', dur: H(1), notes: '日落前到' }),
        S('Page, Arizona', 36.9147, -111.4558, { type: 'lodging' }),
        // Day6
        S('Upper Antelope Canyon', 36.8619, -111.3743, { type: 'sight', fixed: H(9, 30), dur: H(1, 30), notes: '只能跟导览团进，提前预约' }),
        S('Mather Point, Grand Canyon', 36.0617, -112.1079, { type: 'view', dur: H(2) }),
        S('Tusayan, Arizona', 35.9733, -112.1267, { type: 'lodging' }),
        // Day7
        S('Hoover Dam', 36.016, -114.7377, { type: 'sight', dur: H(1) }),
        S('Harry Reid International Airport (LAS)', ...LAS, { type: 'transport', dur: 60, notes: '还车' }),

        // 备选
        S('Angels Landing Trailhead', 37.2592, -112.9507, { type: 'hike', dur: H(5), skip: true, notes: '需要提前抽签拿许可' }),
        S('Dead Horse Point State Park', 38.4706, -109.7406, { type: 'view', dur: H(1), skip: true }),
      ],
    };
  };
})(window.TP);
