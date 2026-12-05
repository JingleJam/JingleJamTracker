(function () {
    let JingleJam = {
        model: null,
        oldModel: null,
        current: [],
        previous: [],
        refreshTime: 10000,         //How often to wait for an API refresh
        waitTime: 5000,             //How long to wait for the data on the backend to be updated
        minRefreshTime: 5000,       //Minimum refresh time for the API
        graphTime: 1000 * 60 * 10,  //Graph should update every 10 minutes
        pageIsVisible: true,
        startYear: 2011,
        domain: '',                 //Root-relative, since the page is also served at /tracker/
        graphDates: {
            minDate: null,
            maxDate: null
        },
        settings: {
            isPounds: true,
        },
        timeLeft: null,
        isLive: function () {
            return !JingleJam.isWaiting() && !JingleJam.hasEnded();
        },
        isWaiting: function () {
            return new Date() <= JingleJam.model.meta.event.startsAt;
        },
        hasEnded: function () {
            return new Date() >= JingleJam.model.meta.event.endsAt;
        }
    };

    //On page setup
    async function onLoad() {
        beforeLoadSetup();

        //Start loops
        await tiltifyLoop();

        if(JingleJam.model){
            afterLoadSetup();
    
            await getPrevious();
            await graphLoop(true);
            hideLoader();
    
            //Start the timed loop
            timedLoop();
        }
        else {
            $('#loader').hide();
            $('#embedContainer #error').show();
        }
    };

    //Runs before the initial data is loaded
    function beforeLoadSetup() {
        //Get the currency stored in session
        JingleJam.settings.isPounds = localStorage.getItem('currency') !== 'false';

        //Check checkbox if the isPounds
        if (JingleJam.settings.isPounds) {
            $('#currencyCheckbox').attr('checked', 'checked')
        }

        //Set Chart Defaults
        Chart.defaults.font.family = '"JJ Montserrat", Montserrat, sans-serif';
        Chart.defaults.font.size = 14;

        //Domain lookup
        if (window.location.hostname.includes('jinglejam.co.uk') ||
            window.location.hostname.includes('squarespace.com') ||
            window.location.hostname.includes('yogscast.com'))
            JingleJam.domain = 'https://dashboard.jinglejam.co.uk';

        //Home and search buttons, except when embedded on the official Jingle Jam sites
        let host = window.location.hostname;
        let isEmbedded = host !== 'dashboard.jinglejam.co.uk' &&
            (host.includes('jinglejam.co.uk') || host.includes('squarespace.com') || host.includes('yogscast.com'));
        if (!isEmbedded) {
            let toolbar = $('<div class="tracker-toolbar"><a class="toolbar-button" id="homeButton" href="/home" title="Home" aria-label="Home"><i class="home icon"></i></a></div>');

            //Search opens over the page, when the search box script is loaded
            if (window.JingleJamSearch) {
                let search = null;
                $('<button class="toolbar-button" id="searchButton" type="button" title="Search" aria-label="Search"><i class="search icon"></i></button>')
                    .on('click', () => {
                        search = search || JingleJamSearch.createOverlay({
                            domain: '',
                            getUrl: result => JingleJamSearch.getPageUrl(result),
                            hint: 'Pick a cause, campaign or team event. Press Esc to close.',
                        });
                        search.open();
                    })
                    .appendTo(toolbar);
            }

            $('#trackerContent').prepend(toolbar);
        }

        //Enable the updating live spinner
        setUpdatingLiveSpinner(true);
    }

    //Runs after the initial data is loaded
    function afterLoadSetup() {

        //Set some compouted data
        JingleJam.graphDates.minDate = JingleJam.model.meta.event.startsAt;//Date.parse('12/01/' + JingleJam.model.meta.event.year + ' 17:00 GMT');
        JingleJam.graphDates.maxDate = Date.parse('01/01/' + (JingleJam.model.meta.event.year + 1) + ' 00:00 GMT');
        JingleJam.timeLeft = getTimeLeft();

        //Setup components
        setupComponents();

        //Replace HTML components with model data
        $('.jj-start-year').text(JingleJam.startYear);
        $('.jj-year').text(JingleJam.model.meta.event.year);
        $('.jj-cause-count').text(JingleJam.model.causes.length);

        //Replace HTML tables with model data
        setTables();

        //Create the charity cards
        createCards();

        //Set the data on load
        updateCounts();
        
        //Position the change counter after counts are updated
        setTimeout(positionChangeCounter, 100);
    }

    //Loop to update data on the page as needed
    function timedLoop() {
        var x = setInterval(function () {
            mainComponent();
        }, 1000);
        mainComponent();
    }

    function mainComponent() {
        //Remove the Live Updating Row if no longer updating live
        toggleLiveRow();

        //Time Left Calculations
        JingleJam.timeLeft = getTimeLeft();
        if (!JingleJam.isWaiting() || JingleJam.timeLeft.totalTime < 0) {
            $('[data-status]').attr('data-status', 'live')
            $('#mainCounterHeader').html('<i class="money icon"></i>Amount Raised');
            if ($('#mainCounter').text().includes('h')) {
                updateGraph();
                updateCounts(true);
            }
        }
        else {
            $('[data-status]').attr('data-status', 'countdown')
            $('#embedContainer #mainCounter').html(JingleJam.timeLeft.days + '<span class="countdown-label">d</span> ' + JingleJam.timeLeft.hours + '<span class="countdown-label">h</span> ' + JingleJam.timeLeft.minutes + '<span class="countdown-label">m</span> ' + JingleJam.timeLeft.seconds + '<span class="countdown-label">s</span> ');
            $('#mainCounterHeader').html('<i class="clock icon"></i>Countdown to ' + JingleJam.model.meta.event.year);
        }
    }

    //Gets the current time left until the JingleJame starts
    function getTimeLeft() {
        var now = new Date().getTime();
        var totalTime = JingleJam.model.meta.event.startsAt - now;

        var days = Math.floor(totalTime / (1000 * 60 * 60 * 24));
        var hours = Math.floor((totalTime % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        var minutes = Math.floor((totalTime % (1000 * 60 * 60)) / (1000 * 60));
        var seconds = Math.floor((totalTime % (1000 * 60)) / 1000);

        hours = String(hours).padStart(2, '0');
        minutes = String(minutes).padStart(2, '0');
        seconds = String(seconds).padStart(2, '0');

        return {
            seconds,
            minutes,
            hours,
            days,
            totalTime
        }
    }

    //Hide the main page loader
    function hideLoader() {
        $('#loader').hide();
        $('#trackerContent').show();
    }

    //Toggle the Live Row
    function toggleLiveRow() {
        if (!JingleJam.isLive()) {
            $('#liveUpdatingRow').parent().addClass('hide-live-update');
        }
        else {
            $('#liveUpdatingRow').parent().removeClass('hide-live-update');
        }
    }

    //Toggles the updating live spinner
    function setUpdatingLiveSpinner(bool) {
        if (bool) {
            $('#liveUpdatingRow .loader').show();
            $('#liveUpdatingRow .loading-circle').hide();
        }
        else {
            $('#liveUpdatingRow .loader').hide();
            $('#liveUpdatingRow .loading-circle').show();
        }
    }

    //Fetchs an endpoint with a required timeout
    async function fetchWithTimeout(resource, timeout = 5000) {
        const controller = new AbortController();
        const fetchId = setTimeout(() => controller.abort(), timeout);
        const response = await fetch(resource, {
            signal: controller.signal
        });
        clearTimeout(fetchId);
        return response;
    }

    //Setup components on the page
    function setupComponents() {
        //Event when the currency checkbox is toggled
        $('#currencyCheckbox').checkbox({
            onChange: function () {
                JingleJam.settings.isPounds = $('#currencyCheckbox').is(':checked');
                localStorage.setItem('currency', JingleJam.settings.isPounds);

                updateCounts(true);
                updateCards(true);
                setTables();
                createGraph();
                setTimeout(positionChangeCounter, 100);
            }
        });

        //Handle when tabbed out of the page
        let hidden;
        let visibilityChange;
        if (typeof document.hidden !== "undefined") { // Opera 12.10 and Firefox 18 and later support
            hidden = "hidden";
            visibilityChange = "visibilitychange";
        } else if (typeof document.msHidden !== "undefined") {
            hidden = "msHidden";
            visibilityChange = "msvisibilitychange";
        } else if (typeof document.webkitHidden !== "undefined") {
            hidden = "webkitHidden";
            visibilityChange = "webkitvisibilitychange";
        }

        if (typeof document.addEventListener === "undefined" || hidden === undefined) {
        } else {
            document.addEventListener(visibilityChange, function () {
                JingleJam.pageIsVisible = !document[hidden];

                //If the loops are not active, ignore this
                if (!JingleJam.isLive())
                    return;

                //If tab is back in focus and the screen did not refresh, refresh it after 1 second
                setTimeout(function () {
                    if (!JingleJam.model.meta.updatedAt || (new Date() - new Date(JingleJam.model.meta.updatedAt)) > (JingleJam.refreshTime + JingleJam.waitTime)) {
                        updateModel();
                    }
                }, 1000);
            }, false);
        }

        //Date Range Slider
        $('#dateRange').slider({
            min: 0,
            max: Math.abs(JingleJam.graphDates.maxDate - JingleJam.graphDates.minDate) / 36e5,
            start: 0,
            end: Math.abs(JingleJam.graphDates.maxDate - JingleJam.graphDates.minDate) / 36e5,
            step: 1,
            smooth: true,
            labelDistance: 24,
            interpretLabel: function (value) {
                let date = addHours(JingleJam.model.meta.event.startsAt, value);

                if (date.getHours() === 0) {
                    if (window.innerWidth < 675) {
                        if (date.getUTCDate() % 2 === 0) {
                            return date.getUTCDate();
                        }
                    }
                    else
                        return date.getUTCDate();
                }
                return "";
            },
            onChange: function (e, min, max) {
                let minDate = addHours(JingleJam.model.meta.event.startsAt, min);
                let maxDate = addHours(JingleJam.model.meta.event.startsAt, max);
                updateStep(minDate.getTime(), maxDate.getTime());
            }
        });
    }

    //Add hours to a date
    function addHours(date, hours) {
        const dateCopy = new Date(date);
        dateCopy.setHours(dateCopy.getUTCHours() + hours);
        return dateCopy;
    }

    //Add seconds to a date
    function addSeconds(date, seconds) {
        const dateCopy = new Date(date);
        dateCopy.setSeconds(dateCopy.getUTCSeconds() + seconds);
        return dateCopy;
    }

    //Formats a currency value
    function formatCurrency(total, decimals = 0, includeSpace = true) {
        let neg = false;
        if (total < 0) {
            neg = true;
            total = Math.abs(total);
        }

        let currency = JingleJam.settings.isPounds ? '£' : '$';

        let amount = 0
        if (decimals > 0)
            amount = parseFloat(total).toFixed(decimals).replace(/(\d)(?=(\d{3})+\.)/g, "$1,").toString();
        else
            amount = parseInt(total).toLocaleString("en-US");

        return (neg ? ("-" + currency) : currency) + (includeSpace ? " " : "") + amount;
    }

    //Formats an integer value
    function formatInt(x) {
        return parseInt(x).toLocaleString();
    }

    //Animates a counter (targetPrimary = pounds, tagetSecondary = dollars for currency values)
    function animateCount(elem, format, targetPrimary, targetSecondary = null) {
        let number = parseFloat($(elem).data('value'));
        let target = targetSecondary === null ? targetPrimary : (JingleJam.settings.isPounds ? targetPrimary : targetSecondary)

        if (isNaN(number))
            number = 0;

        if (!target)
            target = 0;

        let index = 90;
        let diff = Math.abs(target - number);
        let startCurrency = JingleJam.settings.isPounds;

        let direction = 1;
        if(target < number)
            direction = -1;

        if (number !== target) {
            let interval = setInterval(function () {
                if ((direction === 1 && number >= target) || (direction === -1 && number <= target)
                || index === 300 || (startCurrency !== JingleJam.settings.isPounds)) {
                    if ((startCurrency !== JingleJam.settings.isPounds) && targetSecondary !== null) {
                        target = JingleJam.settings.isPounds ? targetPrimary : targetSecondary;
                    }
                    clearInterval(interval);
                    setCount(elem, target, format);

                    return;
                }
                else {
                    formatNumberText(elem, format(number));
                }
                number += direction * incAount(++index, diff)
            }, 20);
        }
        else {
            setCount(elem, target, format);
        }
    }

    //Formats a number counter so that it's displayed properly (for evenly-spaced text)
    function formatNumberText(ele, val) {
        let spans = '';
        for (let digit of val.toString().split('')) {
            let isComma = digit === ',' || digit === '.' || digit === '$' || digit === '£';
            spans += isComma ? `<span class="comma-value">${digit}</span>` : digit;
        }
        $(ele).html(spans);
    }

    //Calculates the increment amount for a animated number
    function incAount(x, diff) {
        let mean = 100;
        let std = 35;
        return Math.max((1.648 * calculateNormalDistribution(x, mean, std)) * diff, .03)
    }

    //Reset Animations
    function resetAnimation() {
        for(let el of document.getElementsByClassName('change-counter')){
            el.classList.remove('hide');
            el.style.animation = 'none';
            el.offsetHeight; /* trigger reflow */
            el.style.animation = null;
        }
        // Position the counter at the top-right of the value text
        positionChangeCounter();
    }

    //Position the change counter at the top-right of the value text
    function positionChangeCounter() {
        const valueElement = document.getElementById('mainCounter');
        const counterDiv = document.querySelector('.main-stat-card .change-counter-div');
        if(valueElement && counterDiv) {
            const valueRect = valueElement.getBoundingClientRect();
            const cardRect = valueElement.closest('.main-stat-card').getBoundingClientRect();
            const leftOffset = valueRect.left - cardRect.left + valueRect.width + 5;
            const topOffset = valueRect.top - cardRect.top - 55;
            counterDiv.style.left = leftOffset + 'px';
            counterDiv.style.right = 'auto';
            counterDiv.style.top = topOffset + 'px';
            counterDiv.style.bottom = 'auto';
        }
    }

    //Calculates a normal distribution value
    function calculateNormalDistribution(x, mean, stdDev) {
        const variance = stdDev ** 2;
        const numerator = Math.exp(-((x - mean) ** 2) / (2 * variance));
        const denominator = Math.sqrt(2 * Math.PI * variance);
        return numerator / denominator;
    }

    //Sets the count of an object (including the data component)
    function setCount(elem, target, format) {
        $(elem).data('value', target);
        formatNumberText(elem, format(target))
    }

    //Helper function to convert hex to RGB
    function hexToRgb(hex) {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result ? {
            r: parseInt(result[1], 16),
            g: parseInt(result[2], 16),
            b: parseInt(result[3], 16)
        } : { r: 226, g: 18, b: 81 };
    }

    //Creates the card components
    function createCards() {
        let conversion = JingleJam.model.meta.dollarConversionRate;

        let sortedCauses = JingleJam.model.causes.sort((a, b) => (a.name > b.name) ? 1 : ((b.name > a.name) ? -1 : 0))
        let causesCards = '';
        for (let cause of sortedCauses) {
            let accentColor = cause.color || '#e21251';
            let rgb = hexToRgb(accentColor);

            causesCards += `
            <a class="card" href="${(JingleJam.isLive() ? cause.donateUrl : cause.url)}" target="_blank" id="card${cause.id}" style="border-left: 3px solid ${accentColor}; --accent-color-rgb: ${rgb.r}, ${rgb.g}, ${rgb.b};">
              <div class="image">
                <img src="${cause.borderedLogo || cause.logo}">
              </div>
              <div class="content">
                <div class="header-text">${cause.name}</div>
                <div class="description">
                    ${cause.description}
                </div>
              </div>
              <div class="total">
                <span class="raised-total">
                    ${JingleJam.settings.isPounds ? formatCurrency(cause.raised) : formatCurrency(cause.raised * conversion)}
                </span>
                <div class="raised-label">
                    RAISED
                </div>
              </div>
            </a>`;
        }
        $('#charityCards').html(causesCards);
    }

    //Update the totals on the charities cards
    function updateCards(instant = false) {
        let conversion = JingleJam.model.meta.dollarConversionRate;

        let sortedCauses = JingleJam.model.causes.sort((a, b) => (a.name > b.name) ? 1 : ((b.name > a.name) ? -1 : 0));
        for (let cause of sortedCauses) {
            if (JingleJam.isWaiting())
                setCount(`#charityCards #card${cause.id} .raised-total`, 0, formatCurrency);
            else if (instant)
                setCount(`#charityCards #card${cause.id} .raised-total`, (JingleJam.settings.isPounds ? cause.raised : cause.raised * conversion), formatCurrency);
            else
                animateCount(`#charityCards #card${cause.id} .raised-total`, formatCurrency, cause.raised, cause.raised * conversion);
        }
    }

    //Set the previous years table with the previous year data
    function setTables() {
        // Find the maximum value for progress bar scaling
        let maxValue = 0;
        for (let year of JingleJam.model.history) {
            let value = JingleJam.settings.isPounds ? year.total.pounds : year.total.dollars;
            if (value > maxValue) maxValue = value;
        }
        
        let table = ''
        for (let year of JingleJam.model.history) {
            let value = JingleJam.settings.isPounds ? year.total.pounds : year.total.dollars;
            let percentage = maxValue > 0 ? (value / maxValue) * 100 : 0;
            table += `<tr>`
            table += `<td label="Year" class="year-label">${year.year}</td>`
            table += `<td label="Raised" class="year-value">${JingleJam.settings.isPounds ? formatCurrency(year.total.pounds) : formatCurrency(year.total.dollars)}</td>`
            table += '</tr>'
            table += `<tr class="progress-row">`
            table += `<td colspan="2" class="progress-cell"><div class="progress-bar-track"><div class="progress-bar-fill" style="width: ${percentage}%"></div></div></td>`
            table += '</tr>'
        }
        $('#yearsTable tbody').html(table);
    }

    function updateCounts(instant = false) {
        //Get the current data
        let conversion = JingleJam.model.meta.dollarConversionRate;

        let avgDollars = !JingleJam.model.donations ? 0 : (JingleJam.model.raised * conversion) / JingleJam.model.donations;
        let avgPounds = !JingleJam.model.donations ? 0 : (JingleJam.model.raised) / JingleJam.model.donations;

        //Update the components instantly
        if (instant) {
            if (!JingleJam.isWaiting()) {
                setCount('#embedContainer #mainCounter', (JingleJam.settings.isPounds ? JingleJam.model.raised : JingleJam.model.raised * conversion), formatCurrency);
                setCount('#embedContainer #bundlesSold', JingleJam.model.collections.redeemed, formatInt);
                setCount('#embedContainer #donationCount', JingleJam.model.donations, (x) => formatInt(x));
                setCount('#embedContainer #averageDonation', (JingleJam.settings.isPounds ? avgPounds : avgDollars), (x) => formatCurrency(x, 2));
            }
            else {
                setCount('#embedContainer #bundlesSold', 0, formatInt);
                setCount('#embedContainer #donationCount', 0, (x) => formatInt(x));
                setCount('#embedContainer #averageDonation', 0, (x) => formatCurrency(x, 2));
            }
        }
        //Update the components by counting up
        else {
            if (!JingleJam.isWaiting()) {
                animateCount('#embedContainer #mainCounter', formatCurrency, JingleJam.model.raised, JingleJam.model.raised * conversion);
                animateCount('#embedContainer #bundlesSold', formatInt, JingleJam.model.collections.redeemed);
                animateCount('#embedContainer #donationCount', (x) => formatInt(x), JingleJam.model.donations);
                animateCount('#embedContainer #averageDonation', (x) => formatCurrency(x, 2), avgPounds, avgDollars);

                if(JingleJam.oldModel){
                    let amount = (JingleJam.settings.isPounds ? JingleJam.model.raised : JingleJam.model.raised * conversion);
                    let oldAmount = (JingleJam.settings.isPounds ? JingleJam.oldModel.raised : JingleJam.oldModel.raised * conversion);
                    let difference = amount - oldAmount;
                    if(difference !== 0){
                        const changeElement = document.getElementById('mainCounterChange');
                        const isPositive = difference > 0;
                        const absDifference = Math.abs(difference);
                        
                        setCount(`#embedContainer #mainCounterChange`, absDifference, (x) => isPositive ? "+ " + formatCurrency(x) : "- " + formatCurrency(x));
                        
                        // Set background color based on positive or negative
                        if(changeElement) {
                            if(isPositive) {
                                changeElement.style.background = 'rgba(46, 204, 113)';
                                changeElement.style.color = '#ffffff';
                            } else {
                                changeElement.style.background = 'rgba(226, 18, 18, 0.9)';
                                changeElement.style.color = '#ffffff';
                            }
                        }
                        
                        resetAnimation();
                        setTimeout(positionChangeCounter, 50);
                    }
                }
            }
            else {
                animateCount('#embedContainer #bundlesSold', formatInt, 0);
                animateCount('#embedContainer #donationCount', (x) => formatInt(x), 0);
                animateCount('#embedContainer #averageDonation', (x) => formatCurrency(x, 2), 0, 0);
            }
        }

        updateCards(instant);

        $('#labelDate').text('Last Updated: ' + new Date(JingleJam.model.meta.updatedAt).toLocaleString());
    }

    //Update the model
    async function updateModel() {
        //If the model does not exist or updating is enabled
        //Also check if the next update time is less than 0 because of the browser tab check
        if (!JingleJam.model || (JingleJam.pageIsVisible && JingleJam.isLive() && getNextUpdateTime() <= 0)) {
            JingleJam.oldModel = JingleJam.model;
            try {
                JingleJam.model = await getTiltify();
            } catch {}

            if(JingleJam.model){
                JingleJam.model.history.reverse();

                if (JingleJam.isLive()){
                    await updateCounts();
                    await createGraph();
                }   
            }
        }
    }

    //Update the graph
    async function updateGraph() {
        if (JingleJam.pageIsVisible) {
            await getCurrent();
            await createGraph();
        }
    }

    //Gets the next update time based on the model update date
    function getNextUpdateTime() {
        if(!JingleJam.model){
            return 0;
        }

        let now = new Date();
        let modelUpdateTime = JingleJam.model.meta.updatedAt ? new Date(JingleJam.model.meta.updatedAt) : new Date();

        return JingleJam.refreshTime - (now.getTime() - modelUpdateTime.getTime()) + JingleJam.waitTime;
    }

    //Run the graph update loop
    async function graphLoop(force = false) {
        //Restart the loop
        setTimeout(function () {
            graphLoop();
        }, JingleJam.graphTime);

        //If the Jingle Jam is not live, ignore the update
        if (!JingleJam.isLive() && !force)
            return;

        setUpdatingLiveSpinner(true);
        await updateGraph();
        setUpdatingLiveSpinner(false);
    }

    //Run the Tiltify update loop
    async function tiltifyLoop() {

        setUpdatingLiveSpinner(true);
        try {
            await updateModel();
        } catch { }
        setUpdatingLiveSpinner(false);

        //Restart the loop
        setTimeout(function () {
            tiltifyLoop();
        }, Math.max(getNextUpdateTime(), JingleJam.minRefreshTime));
    }

    function groupBy(list, keyGetter) {
        const map = new Map();
        list.forEach((item) => {
            const key = keyGetter(item);
            const collection = map.get(key);
            if (!collection) {
                map.set(key, [item]);
            } else {
                collection.push(item);
            }
        });
        return map;
    }

    //Get the current model data
    async function getTiltify() {
        const response = await fetchWithTimeout(JingleJam.domain + '/api/v1/event');

        let data = await response.json();

        data.meta.updatedAt = new Date(data.meta.updatedAt);
        data.meta.event.startsAt = new Date(data.meta.event.startsAt);
        data.meta.event.endsAt = new Date(data.meta.event.endsAt);

        return data;
    }

    //Get the current year graph data
    async function getCurrent() {
        try {
            let response = await fetchWithTimeout(JingleJam.domain + '/api/v1/timeline');

            let points = await response.json();

            for (let point of points) {
                point.time = new Date(point.date);
                point.x = new Date(getDateTimeInGMT(point.time)).getTime();
                point.year = point.time.getFullYear();
            }

            JingleJam.current = groupBy(points, x => x.year);
        }
        catch {
            JingleJam.current = [];
        }
    }

    //Get the previous year graph data
    async function getPrevious() {
        let points = await (await fetchWithTimeout(JingleJam.domain + '/api/v1/timeline/history')).json();

        for (let point of points) {
            point.time = new Date(point.timestamp);

            if (point.time.getMonth() < 10)
                point.x = point.time.setFullYear(JingleJam.model.meta.event.year + 1);
            else
                point.x = point.time.setFullYear(JingleJam.model.meta.event.year);
        }

        JingleJam.previous = groupBy(points, x => x.year);
    }

    function getDateTimeInGMT(date) {
        return `${date.getUTCFullYear()}-${(date.getUTCMonth() + 1)
          .toString()
          .padStart(2, '0')}-${date.getUTCDate().toString().padStart(2, '0')}T${date.getUTCHours()
          .toString()
          .padStart(2, '0')}:${date.getUTCMinutes()
          .toString()
          .padStart(2, '0')}:${date.getUTCSeconds().toString().padStart(2, '0')}.000`;
    }

    const colors = {
        '2016': '#46bdc6',
        '2017': '#ab30c4',
        '2018': '#c1bc1f',
        '2019': '#71f437',
        '2020': '#ff0081',
        '2021': '#6967ff',
        '2022': '#6ba950',
        '2023': '#d64538',
        '2024': '#6e4ee0',
        '2025': '#3ed0dd'
    }
    // The live year is always drawn in Jingle Jam pink, independent of the past-year map above
    const currentYearColor = '#e21251';
    let myChart;

    async function createGraph() {
        let data = {
            type: 'line',
            labels: new Set(),
            datasets: []
        }

        for (let year of JingleJam.previous) {
            if (year[0] < 2016)
                continue;

            year[1].forEach(x => data.labels.add(x.x));
            data.datasets.push({
                label: year[0],
                showLine: true,
                fill: false,
                borderColor: colors[year[0]] + 'BB',
                backgroundColor: colors[year[0]] + 'BB',
                borderWidth: 3,
                pointRadius: 0,
                pointHoverRadius: 3,
                order: 2,
                borderDash: [2],
                data: year[1].filter(x => x.time.getMonth() >= 11).map(function (m) { return { x: m.x, y: m[JingleJam.settings.isPounds ? 'amountPounds' : 'amountDollars'] }; })
            })
        }

        for (let year of JingleJam.current) {
            year[1].forEach(x => data.labels.add(x.x));

            let currentData =  year[1].map(function (m) { return { x: m.x, y: m[JingleJam.settings.isPounds ? 'p' : 'd'] }; });
            
            /*
            if(JingleJam.isLive()){
                currentData.push({
                    x: JingleJam.model.meta.updatedAt.getTime(),
                    y: JingleJam.settings.isPounds ? JingleJam.model.raised.yogscast + JingleJam.model.raised.fundraisers : (JingleJam.model.raised.yogscast + JingleJam.model.raised.fundraisers) * JingleJam.model.meta.dollarConversionRate
                });
            }
                */

            data.datasets.push({
                label: year[0],
                showLine: true,
                fill: false,
                borderColor: currentYearColor,
                backgroundColor: currentYearColor,
                borderWidth: 5,
                pointRadius: 0,
                pointHoverRadius: 5,
                order: 1,
                data: currentData
            })
        }

        if (myChart) {
            // Legend toggles live on Chart.js dataset metadata, which is tied to the
            // dataset objects being replaced here. Carry hidden years across by label.
            const hiddenYears = new Set();
            myChart.data.datasets.forEach((ds, i) => {
                if (!myChart.isDatasetVisible(i))
                    hiddenYears.add(ds.label);
            });
            data.datasets.forEach(ds => {
                if (hiddenYears.has(ds.label))
                    ds.hidden = true;
            });

            myChart.data = data;
            myChart.update('none');
            return;
        }

        let ctxR = $('#comparisonChart')
        myChart = new Chart(ctxR, {
            type: 'scatter',
            data: data,
            options: {
                elements: {
                    line: {
                        tension: .5
                    }
                },
                responsive: true,
                maintainAspectRatio: false,
                hover: {
                    mode: 'nearest',
                    intersect: true
                },
                scales: {
                    x: {
                        type: 'time',
                        time: {
                            displayFormats: {
                                'millisecond': 'D - H:mm',
                                'second': 'D - H:mm',
                                'minute': 'D - H:mm',
                                'hour': 'D - H:00',
                                'day': 'D',
                                'week': 'D',
                                'month': 'D',
                                'quarter': 'D',
                                'year': 'D',
                            }
                        },
                        title: {
                            display: true,
                            text: `Day (GMT)`
                        },
                        min: getDateTimeInGMT(new Date('12/01/' + JingleJam.model.meta.event.year + ' 17:00 GMT')),
                        max: getDateTimeInGMT(new Date('01/01/' + (JingleJam.model.meta.event.year + 1) + ' 00:00 GMT')),
                        grid: {
                            color: '#d4d4d4'
                        }
                    },
                    y: {
                        type: 'linear',
                        title: {
                            display: false,
                            text: 'Amount Raised'
                        },
                        ticks: {
                            // Include a dollar sign in the ticks
                            callback: function (value, index, ticks) {
                                let tickDiff = ticks[1].value - ticks[0].value;
                                if (Math.abs(value) < 1000000)
                                    return formatCurrency(value / 1000, 0, false) + 'k'
                                else if (tickDiff < 10000)
                                    return formatCurrency(value / 1000000, 3, false) + 'm'
                                else if (tickDiff < 100000)
                                    return formatCurrency(value / 1000000, 2, false) + 'm'

                                return formatCurrency(value / 1000000, 1, false) + 'm'
                            }
                        },
                        grid: {
                            color: '#d4d4d4'
                        }
                    }
                },
                plugins: {
                    title: {
                        display: false,
                        text: 'Amount Raised Over Time'
                    },
                    legend: {
                        labels: {
                            // Same `order` as drawing (current year first), then by year
                            sort: function(a, b, chartData) {
                                return (chartData.datasets[a.datasetIndex].order - chartData.datasets[b.datasetIndex].order)
                                    || (parseInt(a.text) - parseInt(b.text));
                            }
                        }
                    },
                    tooltip: {
                        callbacks: {
                            label: function (tooltipItem, data) {
                                return ' ' + tooltipItem.dataset.label + ' - ' + formatCurrency(tooltipItem.raw.y, 0, false) + ' (' + tooltipItem.label + ')';
                            }
                        }
                    }
                },
            }
        });
        myChart.update();
    }

    function updateStep(min, max) {
        min = parseInt(min);
        max = parseInt(max);

        JingleJam.graphDates.minDate = new Date(min);
        JingleJam.graphDates.maxDate = new Date(max);

        myChart.options.scales.x.min = min
        myChart.options.scales.x.max = max
        myChart.update();
    }

    onLoad();
})();