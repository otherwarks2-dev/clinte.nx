"use strict";

var logger = require("../../utils/nexca-logger");
var EventEmitter = require("events");

/**
 * listenE2EE — merges E2EE messages into the same event stream as MQTT.
 *
 * Usage (identical to api.listen):
 *   api.listenE2EE(callback)   // Node-style callback(err, event)
 *   api.listenE2EE()           // returns MessageEmitter
 *
 * Combines:
 *   - Regular MQTT messages    (from api.listenMqtt)
 *   - E2EE encrypted messages  (received via NEXCA native Noise WebSocket)
 *
 * All events share the same shape (type, senderID, threadID, body, etc.),
 * with E2EE events carrying `isE2EE: true`.
 */
module.exports = function (defaultFuncs, api, ctx) {
    return function listenE2EE(callback) {
        class CombinedEmitter extends EventEmitter {
            stopListening(cb) {
                if (api._mqttEmitter && typeof api._mqttEmitter.stopListening === "function") {
                    api._mqttEmitter.stopListening(cb);
                } else if (typeof cb === "function") {
                    cb([]);
                }
                if (ctx.e2ee && ctx.e2ee.connected) {
                    ctx.e2ee.disconnect().catch(() => {});
                }
            }
            stopListeningAsync() {
                return new Promise(res => this.stopListening(res));
            }
        }

        var emitter = new CombinedEmitter();

        var isCallbackMode = typeof callback === "function";
        var globalCallback = isCallbackMode ? callback : function (err, event) {
            if (err) return emitter.emit("error", err);
            emitter.emit("message", event);
        };

// Start regular MQTT listener. `api.listenMqtt` is replaced with this same
        // function once E2EE is connected, so always reach for the raw one.
        var rawListen = api._listenMqttRaw
            || (api.listenMqtt !== api.listenE2EE ? api.listenMqtt : null);
        if (typeof rawListen !== "function" || rawListen === api.listenE2EE) {
            // Never call ourselves: that would recurse until the stack blows.
            var noListen = new Error("listenE2EE: no raw MQTT listener available on this api instance");
            if (isCallbackMode) return globalCallback(noListen, null), emitter;
            throw noListen;
        }
        var mqttEmitter = rawListen(globalCallback);
        api._mqttEmitter = mqttEmitter;

        // Hook E2EE incoming messages (NEXCA native Noise WebSocket).
        // The hook is registered even when the Noise socket is not connected yet:
        // the bot starts listening before connectE2EE() finishes, and registering
        // only after a successful connect meant inbox messages were never seen.
        var e2ee = api.e2ee || ctx.e2ee;
        if (!e2ee || typeof e2ee.onMessage !== "function") {
            logger.warn("listenE2EE", "E2EE bridge unavailable — only MQTT messages will be received.");
            return emitter;
        }
        e2ee.onMessage(function (err, event) {
            if (err) return globalCallback(err, null);
            if (!event) return;

            // Filter self-messages unless selfListen is enabled
            if (!ctx.globalOptions.selfListen && event.senderID === ctx.userID) return;

            event.isE2EE = true;

            if (ctx._middleware && ctx._middleware.count > 0) {
                ctx._middleware.process(event, function (middlewareErr, processedEvent) {
                    if (middlewareErr) return globalCallback(middlewareErr, null);
                    if (processedEvent === null) return;
                    globalCallback(null, processedEvent);
                });
                return;
            }

            globalCallback(null, event);
        });

        if (typeof e2ee.isConnected === "function" && e2ee.isConnected())
            logger.success("listenE2EE", "Combined MQTT + E2EE (Signal/Noise) listener active.");
        else
            logger.warn("listenE2EE", "MQTT listener active; E2EE hook armed and will deliver inbox messages once connectE2EE() succeeds.");

        return emitter;
    };
};
