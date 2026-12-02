// Start a local server with "python3 -m http.server 8000" from the repository root,
// then run "ego-browser nodejs < tests/duo-layout.mjs".
const task = await taskSpace("Smart Clock iPhone Duo 版面驗收");
const page = task.page("p1");
await page.goto("http://127.0.0.1:8000/");
await page.waitForSelector(".flip-clock");

const viewports = [
    [382, 580], [594, 368], // outer display
    [669, 867], [951, 585], // inner display
    [385, 571],             // side-by-side window
    [669, 951], [951, 669], // full display
    [1440, 900]             // desktop
];
const failures = [];
for (const [width, height] of viewports) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {width, height, mobile: true, deviceScaleFactor: 1});
    await page.cdp("Emulation.setSafeAreaInsetsOverride", {insets: {top: 30, right: 18, bottom: 20, left: 12}});
    await page.waitForFunction(size => innerWidth === size, width);
    const issues = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const issues = [];
        const portrait = innerWidth < innerHeight;
        const rotation = document.querySelector('#rotationToggle');
        const initiallyPaused = rotation.getAttribute('aria-pressed') === 'true';
        if (!initiallyPaused) rotation.click();
        const tabs = [...document.querySelectorAll('#indicators .indicator')];
        for (const [i, id] of ["newsCard", "weatherCard", "earthquakeCard", "calendarCard"].entries()) {
            tabs[i].click();
            if (!tabs[i].textContent.trim() || tabs[i].getAttribute('aria-pressed') !== 'true') {
                issues.push(id + " lacks a visible label or selection state");
            }
            if (rotation.textContent !== '繼續' || rotation.getAttribute('aria-pressed') !== 'true') {
                issues.push("manual card selection resumed a paused carousel");
            }
            const card = document.getElementById(id);
            card.getAnimations().forEach(animation => animation.finish());
            const buttons = rect("#styleToggle");
            const clock = rect(".flip-clock");
            const footer = rect(".clock-footer");
            const info = rect(".info-panel");
            if (clock.top < buttons.bottom || clock.left < 0 || clock.right > innerWidth + 1) {
                issues.push("clock overlaps the controls or extends outside the viewport");
            }
            const gap = info.top - footer.bottom;
            if (portrait ? gap < -1 || gap > 110 : info.left < clock.right - 1) {
                issues.push(id + " panel placement (vertical gap " + Math.round(gap) + "px)");
            }
            if (info.top < buttons.bottom || info.right > innerWidth + 1 ||
                (!portrait && rect(".card-indicators").bottom > innerHeight + 1)) {
                issues.push(id + " or its pagination is clipped");
            }
            if (card.scrollWidth > card.clientWidth + 1) issues.push(id + " overflows horizontally");
        }
        if (!initiallyPaused) rotation.click();
        return issues;
    });
    failures.push(...issues.map(issue => width + "×" + height + " " + issue));
}
if (failures.length) throw new Error(failures.join("\n"));
await task.finish({keep: []});
console.log("Passed all " + viewports.length + " layouts and all four cards.");
