// --- Weather report ----------------------------------------------------------
// Weather and city come from whichever weather plugin the user has chosen in the
// Pebble app. The subscription pushes an update whenever the data changes, so
// nothing here polls, uses the network, or asks for a GPS fix.

var PUSH_DELAY_MS  = 200;
var RETRY_DELAY_MS = 2000;
var MAX_RETRIES    = 3;

// The report the watch should be showing. 'CITY' appears in the signal/city text
// layer. 'CONDITIONS' appears in the weather layer: after the temperature if there
// is one, otherwise alone as a raw status string.
var report = { 'CITY': '>> UPLINK <<', 'CONDITIONS': '>> SAMPLING ATMO <<' };
var hasReading = false; // True while the report is real weather, not a status.
var pushTimer = null;

// Coalesced, so a status that is replaced straight away never reaches the watch.
function pushReport() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function() { sendReport(MAX_RETRIES); }, PUSH_DELAY_MS);
}

function sendReport(retriesLeft) {
    pushTimer = null;
    Pebble.sendAppMessage(report,
        function() { console.log('Weather report sent: ' + JSON.stringify(report)); },
        function(e) {
            console.log('Weather report send failed: ' + JSON.stringify(e));
            if (retriesLeft > 0 && !pushTimer) {
                pushTimer = setTimeout(function() { sendReport(retriesLeft - 1); }, RETRY_DELAY_MS);
            }
        }
    );
}

function setStatus(city, conditions) {
    hasReading = false;
    report = { 'CITY': city, 'CONDITIONS': conditions };
    pushReport();
}

// A plugin can leave out any property, and any shape of one.
function textOf(property) {
    var shape = property && (property.shortText || property.longText);
    return shape ? shape.text : '';
}

function conditionOf(properties) {
    // The built-in plugin says "Sunny" for this code, even at night.
    if (textOf(properties.condition_code) === 'sun') return 'Clear';
    return textOf(properties.condition) || 'Unknown';
}

function onWeather(envelope) {
    // Places are in the user's own order, most important first.
    var place = envelope.instances[0];
    if (!place) {
        setStatus('!! NO LOCATION !!', 'ADD IN PEBBLE APP');
        return;
    }

    var properties = place.properties;
    hasReading = true;
    report = {
        // Cut to what the watch has room for, so a long name can't overflow its inbox.
        'CITY':       (textOf(properties.name) || '!! CITY UNDEFINED !!').substring(0, 27),
        'CONDITIONS': conditionOf(properties).substring(0, 31)
    };

    // The reading is in the user's Pebble app units. Send both, each rounded once,
    // so the watch's own Fahrenheit setting doesn't need a conversion or a refetch.
    var reading = properties.temperature && properties.temperature.numericValue;
    if (reading) {
        var isFahrenheit = /F/.test(reading.unit);
        report['TEMPERATURE_C'] = Math.round(isFahrenheit ? (reading.value - 32) * 5 / 9 : reading.value);
        report['TEMPERATURE_F'] = Math.round(isFahrenheit ? reading.value : reading.value * 9 / 5 + 32);
    }
    pushReport();
}

// An error doesn't end the subscription: once the problem clears (the user allows
// Location, say), onWeather is called as usual.
function onWeatherError(err) {
    console.log('Weather source error: ' + err.code + ' - ' + err.message);
    if (err.code === 'PERMISSION_DENIED') { // Refused, or not answered yet.
        setStatus('!! LOC LOCKED !!', 'ALLOW IN PEBBLE APP');
    } else if (!hasReading) {
        setStatus('!! ATMO LINK FAIL !!', '!!' + String(err.code).replace(/_/g, ' ') + '!!');
    }
}

function subscribeToWeather() {
    if (typeof Pebble.subscribeToSource !== 'function') {
        console.log('This version of the Pebble app has no plugin support!');
        setStatus('!! NO PLUGIN API !!', 'UPDATE PEBBLE APP');
        return;
    }

    pushReport();
    Pebble.subscribeToSource({
        category: 'weather',
        item: 'location',
        properties: ['name', 'temperature', 'condition', 'condition_code'],
        limit: 1,
        onData: onWeather,
        onError: onWeatherError
    });
}

// --- Settings ----------------------------------------------------------------
// config.html edits these through 'configmessage'. The watch keeps its own copy.

var SETTINGS_KEY = 'settings';
var CLAY_SETTINGS_KEY = 'clay-settings'; // Where versions built on Clay kept them.

var DEFAULT_SETTINGS = {
    showCity:        true,
    showWeather:     true,
    useFahrenheit:   true,
    changeBacklight: true,
    topText:         'RUNNER // MONITOR'
};

function loadSettings() {
    var saved = null;
    try {
        saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || localStorage.getItem(CLAY_SETTINGS_KEY));
    } catch (e) {
        console.log('Ignoring unreadable settings: ' + e.message);
    }

    var settings = {};
    Object.keys(DEFAULT_SETTINGS).forEach(function(key) {
        var isValid = saved && typeof saved[key] === typeof DEFAULT_SETTINGS[key];
        settings[key] = isValid ? saved[key] : DEFAULT_SETTINGS[key];
    });
    return settings;
}

// Saved only once the watch has it, so the page never shows a setting the watch missed.
function changeSetting(key, value, respond) {
    if (!DEFAULT_SETTINGS.hasOwnProperty(key) || typeof value !== typeof DEFAULT_SETTINGS[key]) {
        respond({ error: 'Invalid setting: ' + key });
        return;
    }

    var message = {};
    message[key] = typeof value === 'boolean' ? (value ? 1 : 0) : value;
    Pebble.sendAppMessage(message,
        function() {
            var settings = loadSettings();
            settings[key] = value;
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
            respond({ ok: true });
        },
        function(e) {
            console.log('Sending ' + key + ' failed: ' + JSON.stringify(e));
            respond({ error: 'Could not reach the watch' });
        }
    );
}

Pebble.addEventListener('configmessage',
    function(e) {
        var message = e.data || {};
        if (message.type === 'load') {
            e.respond({ settings: loadSettings() });
        } else if (message.type === 'set') {
            changeSetting(message.key, message.value, e.respond);
        } else {
            e.respond({ error: 'Unknown message: ' + message.type });
        }
    }
);

// --- Lifecycle ---------------------------------------------------------------
Pebble.addEventListener('ready',
    function(e) {
        console.log('PebbleKit JS ready!');
        subscribeToWeather();
    }
);

// The watch asks for the report again after reconnecting or changing what it shows.
Pebble.addEventListener('appmessage',
    function(e) {
        console.log('AppMessage received!');
        if (e.payload['REQUEST_WEATHER']) {
            pushReport();
        }
    }
);
