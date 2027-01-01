// ==UserScript==
// @name         Steam Economy Enhancer 中文版（稳健增强）
// @icon         data:image/svg+xml,%0A%3Csvg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" fill-rule="evenodd" stroke-linejoin="round" stroke-miterlimit="2" clip-rule="evenodd" viewBox="0 0 267 267"%3E%3Ccircle cx="133.3" cy="133.3" r="133.3" fill="%2326566c"/%3E%3Cpath fill="%23ebebeb" fill-rule="nonzero" d="m50 133 83-83 84 83-84 84-83-84Zm83 62 62-61-62-62v123Z"/%3E%3C/svg%3E
// @namespace    https://github.com/Nuklon
// @author       Nuklon, ncbsz (中文版维护)
// @license      MIT
// @version      7.3.2.7
// @description  增强 Steam 库存、市场和交易报价页面（简体中文汉化版）。
// @match        https://steamcommunity.com/id/*/inventory*
// @match        https://steamcommunity.com/profiles/*/inventory*
// @match        https://steamcommunity.com/market*
// @match        https://steamcommunity.com/tradeoffer*
// @require      https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/jqueryui/1.14.1/jquery-ui.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/async/3.2.6/async.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/localforage/1.10.0/localforage.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/luxon/3.5.0/luxon.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/list.js/2.3.1/list.js
// @require      https://raw.githubusercontent.com/kapetan/jquery-observe/ca67b735bb3ae8d678d1843384ebbe7c02466c61/jquery-observe.js
// @require      https://raw.githubusercontent.com/rmariuzzo/checkboxes.js/91bec667e9172ceb063df1ecb7505e8ed0bae9ba/src/jquery.checkboxes.js
// @grant        unsafeWindow
// @homepageURL  https://github.com/ncbsz/Steam-Economy-Enhancer
// @homepage     https://github.com/ncbsz/Steam-Economy-Enhancer
// @supportURL   https://github.com/ncbsz/Steam-Economy-Enhancer/issues
// @downloadURL  https://raw.githubusercontent.com/ncbsz/Steam-Economy-Enhancer/master/code.user.js
// @updateURL    https://raw.githubusercontent.com/ncbsz/Steam-Economy-Enhancer/master/code.user.js
// ==/UserScript==

/* disable some eslint rules until the code is cleaned up */
/* global unsafeWindow, luxon, jQuery, async, List, localforage */
/* eslint no-undef: off */

// jQuery is already added by Steam, force no conflict mode.
(function ($, async) {
    $.noConflict(true);

    const PAGE_MARKET = 0;
    const PAGE_MARKET_LISTING = 1;
    const PAGE_TRADEOFFER = 2;
    const PAGE_INVENTORY = 3;

    const COLOR_ERROR = '#8A4243';
    const COLOR_SUCCESS = '#407736';
    const COLOR_PENDING = '#908F44';
    const COLOR_PRICE_FAIR = '#496424';
    const COLOR_PRICE_CHEAP = '#837433';
    const COLOR_PRICE_EXPENSIVE = '#813030';
    const COLOR_PRICE_NOT_CHECKED = '#26566c';

    const ERROR_SUCCESS = null;
    const ERROR_FAILED = 1;
    const ERROR_DATA = 2;

    const marketLists = [];
    let totalNumberOfProcessedQueueItems = 0;
    let totalNumberOfQueuedItems = 0;
    let totalPriceWithFeesOnMarket = 0;
    let totalPriceWithoutFeesOnMarket = 0;
    let totalScrap = 0;

    // 批量任务状态：统一驱动右下角任务栏、停止按钮与结果汇总。
    const batchState = {
        active: false,
        stopped: false,
        kind: '',
        label: '',
        total: 0,
        succeeded: 0,
        failed: 0,
        skipped: 0,
        waiting: 0,
        startedAt: 0
    };
    const batchStopHandlers = [];
    const batchRetryTimers = new Set();
    const marketListingRemovedCallbacks = [];

    const enableConsoleLog = false;

    const country = typeof unsafeWindow.g_strCountryCode !== 'undefined' ? unsafeWindow.g_strCountryCode : undefined;
    const isLoggedIn = typeof unsafeWindow.g_rgWalletInfo !== 'undefined' && unsafeWindow.g_rgWalletInfo != null || typeof unsafeWindow.g_bLoggedIn !== 'undefined' && unsafeWindow.g_bLoggedIn;

    const currentPage = window.location.href.includes('.com/market')
        ? window.location.href.includes('market/listings')
            ? PAGE_MARKET_LISTING
            : PAGE_MARKET
        : window.location.href.includes('.com/tradeoffer')
            ? PAGE_TRADEOFFER
            : PAGE_INVENTORY;

    const market = new SteamMarket(
        unsafeWindow.g_rgAppContextData,
        getInventoryUrl(),
        isLoggedIn ? unsafeWindow.g_rgWalletInfo : undefined
    );

    const currencyId =
        isLoggedIn &&
            market != null &&
            market.walletInfo != null &&
            market.walletInfo.wallet_currency != null
            ? market.walletInfo.wallet_currency
            : 3;

    const currencyCountry =
        isLoggedIn &&
            market != null &&
            market.walletInfo != null &&
            market.walletInfo.wallet_country != null
            ? market.walletInfo.wallet_country
            : 'US';

    const currencyCode = unsafeWindow.GetCurrencyCode(currencyId);

    // Currencies affected by the December 2025 Steam Market rule changes.
    // These currencies use round instead of floor.
    // Reference: https://steamcommunity.com/groups/community_market/discussions/0/682988196226679356
    // Alternative approach: Check currency code instead of ID for better reliability
    const CURRENCY_CODES_TO_ROUND = [
        'JPY',  // Japanese Yen (unit: 1)
        'IDR',  // Indonesian Rupiah (unit: 1)
        'UAH',  // Ukrainian Hryvnia (unit: 1)
        'CLP',  // Chilean Peso (unit: 1)
        'COP',  // Colombian Peso (unit: 1)
        'TWD',  // New Taiwan Dollar (unit: 1)
        'KZT',  // Kazakhstani Tenge (unit: 1)
        'CRC',  // Costa Rican Colón (unit: 5)
        'UYU',  // Uruguayan Peso (unit: 1)
        'KRW',  // South Korean Won (unit: 10)
        'VND',  // Vietnamese Dong (unit: 500)
    ];

    // Check if the current currency uses round for fees.
    const useRound = CURRENCY_CODES_TO_ROUND.includes(currencyCode);

    function SteamMarket(appContext, inventoryUrl, walletInfo) {
        this.appContext = appContext;
        this.inventoryUrl = inventoryUrl;
        this.walletInfo = walletInfo;
        this.inventoryUrlBase = inventoryUrl.replace('/inventory/json', '');
        if (!this.inventoryUrlBase.endsWith('/')) {
            this.inventoryUrlBase += '/';
        }
    }

    request.queue = [];
    request.errors = 0;
    request.pending = false;
    request.stopped = false;

    function request(url, options, callback) {
        callback = callback || function () { };

        // If the request was stopped, we don't want to send it to the server and continue other requests.
        if (request.stopped) {
            const error = new Error('Request was not sent to the server, something went wrong');

            setTimeout(() => request.queue.shift()?.(), 1);
            setTimeout(() => callback(error, null), 0);

            return;
        }

        // Add the request to the queue if another one is processing.
        if (request.pending) {
            const args = Array.prototype.slice.call(arguments);

            request.queue.push(() => request(...args));

            return;
        }

        request.pending = true;

        $.ajax({
            url: url,

            type: options.method,

            data: options.data,

            dataType: options.responseType,

            headers: options.headers,

            contentType: options.contentType,

            processData: options.processData,

            /**
             *
             * @param {*} data - parsed response data, if the request was successful.
             * @param {string} statusText - one of `success`, `notmodified`, `nocontent`.
             * @param {XMLHttpRequest} xhr - XMLHttpRequest object with additional jQuery properties.
             */
            success: function (data, statusText, xhr) {
                setTimeout(() => callback(null, data), 0);
            },

            /**
             *
             * @param {XMLHttpRequest} xhr - XMLHttpRequest object with additional jQuery properties.
             * @param {string} statusText - one of `error`, `abort`, `timeout` or `parsererror`.
             * @param {string} httpErrorText - textual portion of the HTTP status, in context of HTTP/2 it may be empty string.
             */
            error: (xhr, statusText, httpErrorText) => {
                const error = new Error(`Request failed with status ${xhr.status || 0} (${statusText === 'error' ? 'http error' : statusText})`);

                error.url = url;
                error.method = options.method;
                error.errorText = statusText || '';
                error.statusCode = xhr.status || 0;
                error.responseText = xhr.responseText || '';

                setTimeout(() => callback(error, null), 0);
            },

            /**
             * @param {XMLHttpRequest} xhr - XMLHttpRequest object with additional jQuery properties.
             * @param {string} statusText - one of `success`, `notmodified`, `nocontent`, `error`, `timeout`, `abort`, or `parsererror`.
             */
            complete: (xhr, statusText) => {
                let delay = 300; // Short delay to avoid hammering the server.

                // Slow down market requests to avoid hitting the rate limits.
                if (url.startsWith('https://steamcommunity.com/market/')) {
                    delay = 1000;
                }

                // Better to wait for a bit longer if we hit an error.
                if (xhr.status === 0 || xhr.status >= 400 || statusText === 'error') {
                    delay = 5000;
                }

                // Probably something broken, better to stop here.
                if ([400, 401, 403, 404, 405, 429].includes(xhr.status)) {
                    if (request.errors++ === 0) {
                        setTimeout(() => request.errors = 0, 5 * 60 * 1000);
                    }

                    if (request.errors >= 5) {
                        request.stopped = true;
                        request.errors = 0;
                        showRequestStoppedNotice();
                    }
                }

                const next = () => {
                    request.pending = false;
                    request.queue.shift()?.();
                }

                setTimeout(next, delay);
            }
        });
    };

    function getInventoryUrl() {
        if (unsafeWindow.g_strInventoryLoadURL) {
            return unsafeWindow.g_strInventoryLoadURL;
        }

        let profileUrl = `${window.location.origin}/my/`;

        if (unsafeWindow.g_strProfileURL) {
            profileUrl = unsafeWindow.g_strProfileURL;
        } else {
            const avatar = document.querySelector('#global_actions a.user_avatar');

            if (avatar) {
                profileUrl = avatar.href;
            }
        }

        return `${profileUrl.replace(/\/$/, '')}/inventory/json/`;
    }

    //#region Settings
    const SETTING_MIN_NORMAL_PRICE = 'SETTING_MIN_NORMAL_PRICE';
    const SETTING_MAX_NORMAL_PRICE = 'SETTING_MAX_NORMAL_PRICE';
    const SETTING_MIN_FOIL_PRICE = 'SETTING_MIN_FOIL_PRICE';
    const SETTING_MAX_FOIL_PRICE = 'SETTING_MAX_FOIL_PRICE';
    const SETTING_MIN_MISC_PRICE = 'SETTING_MIN_MISC_PRICE';
    const SETTING_MAX_MISC_PRICE = 'SETTING_MAX_MISC_PRICE';
    const SETTING_PRICE_OFFSET = 'SETTING_PRICE_OFFSET';
    const SETTING_PRICE_MIN_CHECK_PRICE = 'SETTING_PRICE_MIN_CHECK_PRICE';
    const SETTING_PRICE_MIN_LIST_PRICE = 'SETTING_PRICE_MIN_LIST_PRICE';
    const SETTING_PRICE_ALGORITHM = 'SETTING_PRICE_ALGORITHM';
    const SETTING_PRICE_IGNORE_LOWEST_Q = 'SETTING_PRICE_IGNORE_LOWEST_Q';
    const SETTING_PRICE_HISTORY_HOURS = 'SETTING_PRICE_HISTORY_HOURS';
    const SETTING_INVENTORY_PRICE_LABELS = 'SETTING_INVENTORY_PRICE_LABELS';
    const SETTING_TRADEOFFER_PRICE_LABELS = 'SETTING_TRADEOFFER_PRICE_LABELS';
    const SETTING_QUICK_SELL_BUTTONS = 'SETTING_QUICK_SELL_BUTTONS';
    const SETTING_LAST_CACHE = 'SETTING_LAST_CACHE';
    const SETTING_RELIST_AUTOMATICALLY = 'SETTING_RELIST_AUTOMATICALLY';

    const settingDefaults = {
        SETTING_MIN_NORMAL_PRICE: 0.05,
        SETTING_MAX_NORMAL_PRICE: 2.50,
        SETTING_MIN_FOIL_PRICE: 0.15,
        SETTING_MAX_FOIL_PRICE: 10,
        SETTING_MIN_MISC_PRICE: 0.05,
        SETTING_MAX_MISC_PRICE: 10,
        SETTING_PRICE_OFFSET: 0.00,
        SETTING_PRICE_MIN_CHECK_PRICE: 0.00,
        SETTING_PRICE_MIN_LIST_PRICE: 0.03,
        SETTING_PRICE_ALGORITHM: 1,
        SETTING_PRICE_IGNORE_LOWEST_Q: 1,
        SETTING_PRICE_HISTORY_HOURS: 12,
        SETTING_INVENTORY_PRICE_LABELS: 1,
        SETTING_TRADEOFFER_PRICE_LABELS: 1,
        SETTING_QUICK_SELL_BUTTONS: 1,
        SETTING_LAST_CACHE: 0,
        SETTING_RELIST_AUTOMATICALLY: 0
    };

    function getSettingWithDefault(name) {
        return getLocalStorageItem(name) || (name in settingDefaults ? settingDefaults[name] : null);
    }

    function setSetting(name, value) {
        setLocalStorageItem(name, value);
    }
    //#endregion

    //#region Storage

    const storagePersistent = localforage.createInstance({
        name: 'see_persistent'
    });

    let storageSession;

    const currentUrl = new URL(window.location.href);
    const noCache = currentUrl.searchParams.get('no-cache') != null;

    // This does not work the same as the 'normal' session storage because opening a new browser session/tab will clear the cache.
    // For this reason, a rolling cache is used.
    if (getSessionStorageItem('SESSION') == null || noCache) {
        let lastCache = getSettingWithDefault(SETTING_LAST_CACHE);
        if (lastCache > 5) {
            lastCache = 0;
        }

        setSetting(SETTING_LAST_CACHE, lastCache + 1);

        storageSession = localforage.createInstance({
            name: `see_session_${lastCache}`
        });

        storageSession.clear(); // Clear any previous data.
        setSessionStorageItem('SESSION', lastCache);
    } else {
        storageSession = localforage.createInstance({
            name: `see_session_${getSessionStorageItem('SESSION')}`
        });
    }

    function getLocalStorageItem(name) {
        try {
            return localStorage.getItem(name);
        } catch (e) {
            logConsole(`Failed to get local storage item ${name}, ${e}.`);
            return null;
        }
    }

    function setLocalStorageItem(name, value) {
        try {
            localStorage.setItem(name, value);
            return true;
        } catch (e) {
            logConsole(`Failed to set local storage item ${name}, ${e}.`);
            return false;
        }
    }

    function getSessionStorageItem(name) {
        try {
            return sessionStorage.getItem(name);
        } catch (e) {
            logConsole(`Failed to get session storage item ${name}, ${e}.`);
            return null;
        }
    }

    function setSessionStorageItem(name, value) {
        try {
            sessionStorage.setItem(name, value);
            return true;
        } catch (e) {
            logConsole(`Failed to set session storage item ${name}, ${e}.`);
            return false;
        }
    }
    //#endregion

    //#region Price helpers
    function formatPrice(valueInCents) {
        return unsafeWindow.v_currencyformat(valueInCents, currencyCode, currencyCountry);
    }

    function getPriceInformationFromItem(item) {
        const isTradingCard = getIsTradingCard(item);
        const isFoilTradingCard = getIsFoilTradingCard(item);
        return getPriceInformation(isTradingCard, isFoilTradingCard);
    }

    function getPriceInformation(isTradingCard, isFoilTradingCard) {
        let maxPrice = 0;
        let minPrice = 0;

        if (!isTradingCard) {
            maxPrice = getSettingWithDefault(SETTING_MAX_MISC_PRICE);
            minPrice = getSettingWithDefault(SETTING_MIN_MISC_PRICE);
        } else {
            maxPrice = isFoilTradingCard
                ? getSettingWithDefault(SETTING_MAX_FOIL_PRICE)
                : getSettingWithDefault(SETTING_MAX_NORMAL_PRICE);
            minPrice = isFoilTradingCard
                ? getSettingWithDefault(SETTING_MIN_FOIL_PRICE)
                : getSettingWithDefault(SETTING_MIN_NORMAL_PRICE);
        }

        maxPrice = maxPrice * 100.0;
        minPrice = minPrice * 100.0;

        const maxPriceBeforeFees = market.getPriceBeforeFees(maxPrice);
        const minPriceBeforeFees = market.getPriceBeforeFees(minPrice);

        return {
            maxPrice,
            minPrice,
            maxPriceBeforeFees,
            minPriceBeforeFees
        };
    }

    // Calculates the average history price, before the fee.
    function calculateAverageHistoryPriceBeforeFees(history) {
        let highest = 0;
        let total = 0;

        if (history != null) {
            // Highest average price in the last xx hours.
            const timeAgo = Date.now() - getSettingWithDefault(SETTING_PRICE_HISTORY_HOURS) * 60 * 60 * 1000;

            history.forEach((historyItem) => {
                const d = new Date(historyItem[0]);
                if (d.getTime() > timeAgo) {
                    highest += historyItem[1] * historyItem[2];
                    total += historyItem[2];
                }
            });
        }

        if (total == 0) {
            return 0;
        }

        highest = Math.floor(highest / total);
        return market.getPriceBeforeFees(highest);
    }

    // Calculates the listing price, before the fee.
    function calculateListingPriceBeforeFees(orderbook) {
        if (typeof orderbook === 'undefined' ||
            orderbook == null ||
            orderbook.lowest_sell_order == null ||
            orderbook.sell_order_graph == null) {
            return 0;
        }

        let listingPrice = market.getPriceBeforeFees(orderbook.lowest_sell_order);

        const shouldIgnoreLowestListingOnLowQuantity = getSettingWithDefault(SETTING_PRICE_IGNORE_LOWEST_Q) == 1;

        if (shouldIgnoreLowestListingOnLowQuantity && orderbook.sell_order_graph.length >= 2) {
            const listingPrice2ndLowest = market.getPriceBeforeFees(orderbook.sell_order_graph[1][0] * 100);

            if (listingPrice2ndLowest > listingPrice) {
                const numberOfListingsLowest = orderbook.sell_order_graph[0][1];
                const numberOfListings2ndLowest = orderbook.sell_order_graph[1][1];

                const percentageLower = 100 * (numberOfListingsLowest / numberOfListings2ndLowest);

                // The percentage should change based on the quantity (for example, 1200 listings vs 5, or 1 vs 25).
                if (numberOfListings2ndLowest >= 1000 && percentageLower <= 5) {
                    listingPrice = listingPrice2ndLowest;
                } else if (numberOfListings2ndLowest < 1000 && percentageLower <= 10) {
                    listingPrice = listingPrice2ndLowest;
                } else if (numberOfListings2ndLowest < 100 && percentageLower <= 15) {
                    listingPrice = listingPrice2ndLowest;
                } else if (numberOfListings2ndLowest < 50 && percentageLower <= 20) {
                    listingPrice = listingPrice2ndLowest;
                } else if (numberOfListings2ndLowest < 25 && percentageLower <= 25) {
                    listingPrice = listingPrice2ndLowest;
                } else if (numberOfListings2ndLowest < 10 && percentageLower <= 30) {
                    listingPrice = listingPrice2ndLowest;
                }
            }
        }

        return listingPrice;
    }

    function calculateBuyOrderPriceBeforeFees(orderbook) {
        if (orderbook == null || orderbook.highest_buy_order == null || orderbook.highest_buy_order <= 0) {
            return 0;
        }

        return market.getPriceBeforeFees(orderbook.highest_buy_order);
    }

    // Calculate the sell price based on the history and listings.
    // applyOffset specifies whether the price offset should be applied when the listings are used to determine the price.
    function calculateSellPriceBeforeFees(history, orderbook, applyOffset, minPriceBeforeFees, maxPriceBeforeFees) {
        const historyPrice = calculateAverageHistoryPriceBeforeFees(history);
        const listingPrice = calculateListingPriceBeforeFees(orderbook);
        const buyPrice = calculateBuyOrderPriceBeforeFees(orderbook);

        const shouldUseAverage = getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 1;
        const shouldUseBuyOrder = getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 3;
        const shouldUseHistory = getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 4;

        // If the highest average price is lower than the first listing, return the offset + that listing.
        // Otherwise, use the highest average price instead.
        let calculatedPrice = 0;
        if (shouldUseBuyOrder && buyPrice > 0) {
            calculatedPrice = buyPrice;
        } else if (shouldUseBuyOrder) {
            // 没有求购单时退回最低出售挂单/历史均价，避免用 1 分钱兜底导致异常低价。
            calculatedPrice = listingPrice > 0 ? listingPrice : historyPrice;
        } else if ((historyPrice < listingPrice || !shouldUseAverage) && !shouldUseHistory) {
            calculatedPrice = listingPrice;
        } else {
            calculatedPrice = historyPrice;
        }

        let changedToMax = false;
        // List for the maximum price if there are no listings yet.
        if (calculatedPrice == 0) {
            calculatedPrice = maxPriceBeforeFees;
            changedToMax = true;
        }


        // Apply the offset to the calculated price, but only if the price wasn't changed to the max (as otherwise it's impossible to list for this price).
        if (!changedToMax && applyOffset) {
            calculatedPrice = calculatedPrice + getSettingWithDefault(SETTING_PRICE_OFFSET) * 100;
        }


        // Keep our minimum and maximum in mind.
        calculatedPrice = clamp(calculatedPrice, minPriceBeforeFees, maxPriceBeforeFees);

        // In case there's a buy order higher than the calculated price.
        if (!shouldUseHistory && typeof orderbook !== 'undefined' && orderbook != null && orderbook.highest_buy_order != null) {
            const buyOrderPrice = market.getPriceBeforeFees(orderbook.highest_buy_order);
            if (buyOrderPrice > calculatedPrice) {
                calculatedPrice = buyOrderPrice;
            }
        }

        return calculatedPrice;
    }
    //#endregion

    //#region Integer helpers
    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => {
            switch (char) {
                case '&':
                    return '&amp;';
                case '<':
                    return '&lt;';
                case '>':
                    return '&gt;';
                case '"':
                    return '&quot;';
                default:
                    return '&#39;';
            }
        });
    }

    function getRandomInt(min, max) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    function getNumberOfDigits(x) {
        return (Math.log10((x ^ x >> 31) - (x >> 31)) | 0) + 1;
    }

    function padLeftZero(str, max) {
        str = str.toString();
        return str.length < max ? padLeftZero(`0${str}`, max) : str;
    }

    function replaceNonNumbers(str) {
        return str.replace(/\D/g, '');
    }
    //#endregion

    //#region Steam Market

    // Sell an item with a price in cents.
    // Price is before fees.
    SteamMarket.prototype.sellItem = function (item, price, callback /*err, data*/) {
        const url = `${window.location.origin}/market/sellitem/`;

        const options = {
            method: 'POST',
            data: {
                sessionid: readCookie('sessionid'),
                appid: item.appid,
                contextid: item.contextid,
                assetid: item.assetid || item.id,
                amount: item.amount || 1,
                price: price
            },
            responseType: 'json'
        };

        request(url, options, callback);
    };

    // Removes an item.
    // Item is the unique item id.
    SteamMarket.prototype.removeListing = function (item, isBuyOrder, callback /*err, data*/) {
        const url = isBuyOrder
            ? `${window.location.origin}/market/cancelbuyorder/`
            : `${window.location.origin}/market/removelisting/${item}`;

        const options = {
            method: 'POST',
            data: {
                sessionid: readCookie('sessionid'),
                ...(isBuyOrder ? { buy_orderid: item } : {})
            },
            responseType: 'json'
        };

        request(
            url,
            options,
            (error, data) => {
                if (error) {
                    callback(ERROR_FAILED);
                    return;
                }

                callback(ERROR_SUCCESS, data);
            }
        );
    };

    // Get the price history for an item.
    //
    // PriceHistory is an array of prices in the form [data, price, number sold].
    // Example: [["Fri, 19 Jul 2013 01:00:00 +0000",7.30050206184,362]]
    // Prices are ordered by oldest to most recent.
    // Price is inclusive of fees.
    SteamMarket.prototype.getPriceHistory = function (item, cache, callback) {
        const shouldUseAverage = (getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 1) || (getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 4);

        if (!shouldUseAverage) {
            // The price history is only used by the "average price" calculation
            return callback(ERROR_SUCCESS, null, true);
        }

        try {
            const market_name = getMarketHashName(item);
            if (market_name == null) {
                callback(ERROR_FAILED);
                return;
            }

            const appid = item.appid;

            if (cache) {
                const storage_hash = `pricehistory_${appid}+${market_name}`;

                storageSession.getItem(storage_hash).
                    then((value) => {
                        if (value != null) {
                            callback(ERROR_SUCCESS, value, true);
                        } else {
                            market.getCurrentPriceHistory(appid, market_name, callback);
                        }
                    }).
                    catch(() => {
                        market.getCurrentPriceHistory(appid, market_name, callback);
                    });
            } else {
                market.getCurrentPriceHistory(appid, market_name, callback);
            }
        } catch {
            return callback(ERROR_FAILED);
        }
    };

    SteamMarket.prototype.getGooValue = function (item, callback) {
        try {
            let appid = item.market_fee_app;

            for (const action of item.owner_actions) {
                if (!action.link || !action.link.startsWith('javascript:GetGooValue')) {
                    continue;
                }

                const rgMatches = action.link.match(/GetGooValue\( *'%contextid%', *'%assetid%', *'?(?<appid>[0-9]+)'?/);

                if (!rgMatches) {
                    continue;
                }

                appid = rgMatches.groups.appid;
                break;
            }

            const url = `${this.inventoryUrlBase}ajaxgetgoovalue/`;

            const options = {
                method: 'GET',
                data: {
                    sessionid: readCookie('sessionid'),
                    appid: appid,
                    assetid: item.assetid,
                    contextid: item.contextid
                },
                responseType: 'json'
            };

            request(
                url,
                options,
                (error, data) => {
                    if (error) {
                        callback(ERROR_FAILED, data);
                        return;
                    }

                    callback(ERROR_SUCCESS, data);
                }
            );
        } catch {
            return callback(ERROR_FAILED);
        }
        //http://steamcommunity.com/auction/ajaxgetgoovalueforitemtype/?appid=582980&item_type=18&border_color=0
        // OR
        //http://steamcommunity.com/my/ajaxgetgoovalue/?sessionid=xyz&appid=535690&assetid=4830605461&contextid=6
        //sessionid=xyz
        //appid = 535690
        //assetid = 4830605461
        //contextid = 6
    };


    // Grinds the item into gems.
    SteamMarket.prototype.grindIntoGoo = function (item, callback) {
        try {
            const url = `${this.inventoryUrlBase}ajaxgrindintogoo/`;

            const options = {
                method: 'POST',
                data: {
                    sessionid: readCookie('sessionid'),
                    appid: item.market_fee_app,
                    assetid: item.assetid,
                    contextid: item.contextid,
                    goo_value_expected: item.goo_value_expected
                },
                responseType: 'json'
            };

            request(
                url,
                options,
                (error, data) => {
                    if (error) {
                        callback(ERROR_FAILED, data);
                        return;
                    }

                    callback(ERROR_SUCCESS, data);
                }
            );
        } catch {
            return callback(ERROR_FAILED);
        }

        //sessionid = xyz
        //appid = 535690
        //assetid = 4830605461
        //contextid = 6
        //goo_value_expected = 10
        //http://steamcommunity.com/my/ajaxgrindintogoo/
    };


    // Unpacks the booster pack.
    SteamMarket.prototype.unpackBoosterPack = function (item, callback) {
        try {
            const url = `${this.inventoryUrlBase}ajaxunpackbooster/`;

            const options = {
                method: 'POST',
                data: {
                    sessionid: readCookie('sessionid'),
                    appid: item.market_fee_app,
                    communityitemid: item.assetid
                },
                responseType: 'json'
            };

            request(
                url,
                options,
                (error, data) => {
                    if (error) {
                        callback(ERROR_FAILED, data);
                        return;
                    }

                    callback(ERROR_SUCCESS, data);
                }
            );
        } catch {
            return callback(ERROR_FAILED);
        }

        //sessionid = xyz
        //appid = 535690
        //communityitemid = 4830605461
        //http://steamcommunity.com/my/ajaxunpackbooster/
    };

    // Get the current price history for an item.
    SteamMarket.prototype.getCurrentPriceHistory = function (appid, market_name, callback) {
        const url = `${window.location.origin}/market/pricehistory/`;

        const options = {
            method: 'GET',
            data: {
                appid: appid,
                market_hash_name: market_name
            },
            responseType: 'json'
        };

        request(
            url,
            options,
            (error, data) => {
                if (error) {
                    callback(ERROR_FAILED);
                    return;
                }

                if (data && (!data.success || !data.prices)) {
                    callback(ERROR_DATA);
                    return;
                }

                // Multiply prices so they're in pennies.
                for (let i = 0; i < data.prices.length; i++) {
                    data.prices[i][1] *= 100;
                    data.prices[i][2] = parseInt(data.prices[i][2]);
                }

                // Store the price history in the session storage.
                const storage_hash = `pricehistory_${appid}+${market_name}`;
                storageSession.setItem(storage_hash, data.prices);

                callback(ERROR_SUCCESS, data.prices, false);
            }
        );
    };

    function buildOrderBook(data) {
        if (!data || !data.success || !data.data) {
            return null;
        }

        const orderBook = data.data;

        const buildGraph = (compactOrders) => {
            const graph = [];

            if (!Array.isArray(compactOrders)) {
                return graph;
            }

            for (let i = 0; i < compactOrders.length; i += 2) {
                const price = parseInt(compactOrders[i], 10);
                const quantity = parseInt(compactOrders[i + 1], 10);

                if (isNaN(price) || isNaN(quantity)) {
                    continue;
                }

                graph.push([
                    price / 100,
                    quantity,
                    ''
                ]);
            }

            return graph;
        };

        return {
            success: 1,
            highest_buy_order: orderBook.amtMaxBuyOrder != null ? parseInt(orderBook.amtMaxBuyOrder, 10) : 0,
            lowest_sell_order: orderBook.amtMinSellOrder != null ? parseInt(orderBook.amtMinSellOrder, 10) : 0,
            buy_order_graph: buildGraph(orderBook.rgCompactBuyOrders),
            sell_order_graph: buildGraph(orderBook.rgCompactSellOrders),
            cBuyOrders: orderBook.cBuyOrders,
            cSellOrders: orderBook.cSellOrders,
            eCurrency: orderBook.eCurrency
        };
    }

    // Get the order book for this item in the market, with more information.
    SteamMarket.prototype.getOrderBook = function (item, cache, callback) {
        try {
            const market_name = getMarketHashName(item);
            if (market_name == null) {
                callback(ERROR_FAILED);
                return;
            }

            const appid = item.appid;

            if (cache) {
                const storage_hash = `orderbook_${appid}+${market_name}`;
                storageSession.getItem(storage_hash).
                    then((value) => {
                        if (value != null) {
                            callback(ERROR_SUCCESS, value, true);
                        } else {
                            market.getCurrentOrderBook(item, market_name, callback);
                        }
                    }).
                    catch(() => {
                        market.getCurrentOrderBook(item, market_name, callback);
                    });
            } else {
                market.getCurrentOrderBook(item, market_name, callback);
            }

        } catch {
            return callback(ERROR_FAILED);
        }
    };

    // Get the current order book for this item in the market.
    SteamMarket.prototype.getCurrentOrderBook = function (item, market_name, callback) {
        const url = `${window.location.origin}/market/orderbook`;

        const options = {
            method: 'GET',
            data: {
                q: 'Load',
                qp: JSON.stringify([item.appid, market_name])
            },
            responseType: 'json'
        };

        request(
            url,
            options,
            (error, data) => {
                if (error) {
                    callback(ERROR_FAILED, null);
                    return;
                }

                const orderbook = buildOrderBook(data?.data);
                if (orderbook == null) {
                    callback(ERROR_DATA, null);
                    return;
                }

                // Store the order book in the session storage.
                const storage_hash = `orderbook_${item.appid}+${market_name}`;
                storageSession.setItem(storage_hash, orderbook);

                callback(ERROR_SUCCESS, orderbook, false);
            }
        );
    };

    // Calculate the price before fees (seller price) from the buyer price
    SteamMarket.prototype.getPriceBeforeFees = function (price, item) {
        let publisherFee = -1;

        if (item != null) {
            if (item.market_fee != null) {
                publisherFee = item.market_fee;
            } else if (item.description != null && item.description.market_fee != null) {
                publisherFee = item.description.market_fee;
            }
        }

        if (publisherFee == -1) {
            if (this.walletInfo != null) {
                publisherFee = this.walletInfo['wallet_publisher_fee_percent_default'];
            } else {
                publisherFee = 0.10;
            }
        }

        price = Math.round(price);
        const feeInfo = CalculateFeeAmount(price, publisherFee, this.walletInfo);

        return (price > feeInfo.fees) ? price - feeInfo.fees : 1;
    };

    // Calculate the buyer price from the seller price
    SteamMarket.prototype.getPriceIncludingFees = function (price, item) {
        let publisherFee = -1;
        if (item != null) {
            if (item.market_fee != null) {
                publisherFee = item.market_fee;
            } else if (item.description != null && item.description.market_fee != null) {
                publisherFee = item.description.market_fee;
            }
        }
        if (publisherFee == -1) {
            if (this.walletInfo != null) {
                publisherFee = this.walletInfo['wallet_publisher_fee_percent_default'];
            } else {
                publisherFee = 0.10;
            }
        }

        price = Math.round(price);
        const feeInfo = CalculateAmountToSendForDesiredReceivedAmount(price, publisherFee, this.walletInfo);
        return feeInfo.amount;
    };
    //#endregion

    //#region Steam Market / Inventory helpers
    function getMarketHashName(item) {
        if (item == null) {
            return null;
        }

        if (item.description != null && item.description.market_hash_name != null) {
            return item.description.market_hash_name;
        }

        if (item.description != null && item.description.name != null) {
            return item.description.name;
        }

        if (item.market_hash_name != null) {
            return item.market_hash_name;
        }

        if (item.name != null) {
            return item.name;
        }

        return null;
    }

    function getIsCrate(item) {
        if (item == null) {
            return false;
        }
        // This is available on the inventory page.
        const tags = item.tags != null
            ? item.tags
            : item.description != null && item.description.tags != null
                ? item.description.tags
                : null;
        if (tags != null) {
            let isTaggedAsCrate = false;
            tags.forEach((arrayItem) => {
                if (arrayItem.category == 'Type') {
                    if (arrayItem.internal_name == 'Supply Crate') {
                        isTaggedAsCrate = true;
                    }
                }
            });
            if (isTaggedAsCrate) {
                return true;
            }
        }
    }

    function getIsTradingCard(item) {
        if (item == null) {
            return false;
        }

        // This is available on the inventory page.
        const tags = item.tags != null
            ? item.tags
            : item.description != null && item.description.tags != null
                ? item.description.tags
                : null;
        if (tags != null) {
            let isTaggedAsTradingCard = false;
            tags.forEach((arrayItem) => {
                if (arrayItem.category == 'item_class') {
                    if (arrayItem.internal_name == 'item_class_2') { // trading card.
                        isTaggedAsTradingCard = true;
                    }
                }
            });
            if (isTaggedAsTradingCard) {
                return true;
            }
        }

        // This is available on the market page.
        if (item.owner_actions != null) {
            for (let i = 0; i < item.owner_actions.length; i++) {
                if (item.owner_actions[i].link == null) {
                    continue;
                }

                // Cards include a link to the gamecard page.
                // For example: "http://steamcommunity.com/my/gamecards/503820/".
                if (item.owner_actions[i].link.toString().toLowerCase().includes('gamecards')) {
                    return true;
                }
            }
        }

        // A fallback for the market page (only works with language on English).
        if (item.type != null && item.type.toLowerCase().includes('trading card')) {
            return true;
        }

        return false;
    }

    function canGrindIntoGems(item) {
        if (item == null || item.owner_actions == null) {
            return false;
        }

        for (const key in item.owner_actions) {
            const action = item.owner_actions[key];
            if (action != null && action.link != null && String(action.link).includes('GetGooValue')) {
                return true;
            }
        }

        return false;
    }

    function canOpenBooster(item) {
        if (item == null || item.owner_actions == null) {
            return false;
        }

        for (const key in item.owner_actions) {
            const action = item.owner_actions[key];
            if (action != null && action.link != null && String(action.link).includes('OpenBooster')) {
                return true;
            }
        }

        return false;
    }

    // 返回重复条目：同一 classid 只保留第一次出现，其余视为重复（保持旧版筛选语义）。
    function getDuplicateItemEntries(items) {
        const seen = new Set();
        return items.filter((item) => {
            const key = item.classid;
            if (seen.has(key)) {
                return true;
            }
            seen.add(key);
            return false;
        });
    }

    function getIsFoilTradingCard(item) {
        if (!getIsTradingCard(item)) {
            return false;
        }

        // This is available on the inventory page.
        const tags = item.tags != null
            ? item.tags
            : item.description != null && item.description.tags != null
                ? item.description.tags
                : null;
        if (tags != null) {
            let isTaggedAsFoilTradingCard = false;
            tags.forEach((arrayItem) => {
                if (arrayItem.category == 'cardborder' && arrayItem.internal_name == 'cardborder_1') { // foil border.
                    isTaggedAsFoilTradingCard = true;
                }
            });
            if (isTaggedAsFoilTradingCard) {
                return true;
            }
        }

        // This is available on the market page.
        if (item.owner_actions != null) {
            for (let i = 0; i < item.owner_actions.length; i++) {
                if (item.owner_actions[i].link == null) {
                    continue;
                }

                // Cards include a link to the gamecard page.
                // The border parameter specifies the foil cards.
                // For example: "http://steamcommunity.com/my/gamecards/503820/?border=1".
                if (item.owner_actions[i].link.toString().toLowerCase().includes('gamecards') &&
                    item.owner_actions[i].link.toString().toLowerCase().includes('border')) {
                    return true;
                }
            }
        }

        // A fallback for the market page (only works with language on English).
        if (item.type != null && item.type.toLowerCase().includes('foil trading card')) {
            return true;
        }

        return false;
    }

    function CalculateFeeAmount(amount, publisherFee, walletInfo) {
        if (walletInfo == null || !walletInfo['wallet_fee']) {
            return {
                fees: 0
            };
        }

        publisherFee = publisherFee == null ? 0 : publisherFee;
        // Since CalculateFeeAmount has a Math.floor, we could be off a cent or two. Let's check:
        let iterations = 0; // shouldn't be needed, but included to be sure nothing unforseen causes us to get stuck
        let nEstimatedAmountOfWalletFundsReceivedByOtherParty =
            parseInt((amount - parseInt(walletInfo['wallet_fee_base'])) /
                (parseFloat(walletInfo['wallet_fee_percent']) + parseFloat(publisherFee) + 1));
        let bEverUndershot = false;
        let fees = CalculateAmountToSendForDesiredReceivedAmount(
            nEstimatedAmountOfWalletFundsReceivedByOtherParty,
            publisherFee,
            walletInfo
        );
        while (fees.amount != amount && iterations < 10) {
            if (fees.amount > amount) {
                if (bEverUndershot) {
                    fees = CalculateAmountToSendForDesiredReceivedAmount(
                        nEstimatedAmountOfWalletFundsReceivedByOtherParty - 1,
                        publisherFee,
                        walletInfo
                    );
                    fees.steam_fee += amount - fees.amount;
                    fees.fees += amount - fees.amount;
                    fees.amount = amount;
                    break;
                } else {
                    nEstimatedAmountOfWalletFundsReceivedByOtherParty--;
                }
            } else {
                bEverUndershot = true;
                nEstimatedAmountOfWalletFundsReceivedByOtherParty++;
            }
            fees = CalculateAmountToSendForDesiredReceivedAmount(
                nEstimatedAmountOfWalletFundsReceivedByOtherParty,
                publisherFee,
                walletInfo
            );
            iterations++;
        }
        // fees.amount should equal the passed in amount
        return fees;
    }

    // Clamps cur between min and max (inclusive).
    function clamp(cur, min, max) {
        if (cur < min) {
            cur = min;
        }

        if (cur > max) {
            cur = max;
        }

        return cur;
    }

    // Strangely named function, it actually works out the fees and buyer price for a seller price
    // Updated for December 2025 Steam Market rule changes:
    // - 12 specific currencies now use round instead of floor for fees
    // - Global minimum fee increased to $0.01 for both Steam fee and publisher fee
    // Reference: https://steamcommunity.com/groups/community_market/discussions/0/682988196226679356/
    function CalculateAmountToSendForDesiredReceivedAmount(receivedAmount, publisherFee, walletInfo) {
        if (walletInfo == null || !walletInfo['wallet_fee']) {
            return {
                amount: receivedAmount
            };
        }

        // Select the appropriate rounding function based on currency.
        const roundFee = useRound ? Math.round : Math.floor;

        // December 2025 change: Both Steam fee and publisher fee now have a minimum of $0.01.
        // The wallet_fee_minimum from Steam represents $0.01 in the user's local currency.
        // Previously, publisher fee minimum was hardcoded to 1 (the smallest currency unit),
        // but now it should also be at least $0.01 equivalent in local currency.
        const minFee = walletInfo['wallet_fee_minimum'] || 1;

        publisherFee = publisherFee == null ? 0 : publisherFee;

        // IMPORTANT: Apply rounding/flooring BEFORE comparing with minimum fee.
        // Correct order per Steam's December 2025 rule changes:
        // 1. Calculate percentage fee (e.g., 0.05 * receivedAmount)
        // 2. Add base fee (usually 0)
        // 3. Apply round/floor based on currency
        // 4. Compare with minimum fee and take maximum
        const nSteamFee = Math.max(
            parseInt(roundFee(receivedAmount * parseFloat(walletInfo['wallet_fee_percent']) + parseInt(walletInfo['wallet_fee_base']))),
            minFee
        );

        // Publisher fee: same logic, round/floor first, then compare with minFee
        const nPublisherFee = publisherFee > 0 ? Math.max(
            parseInt(roundFee(receivedAmount * publisherFee)),
            minFee
        ) : 0;
        const nAmountToSend = receivedAmount + nSteamFee + nPublisherFee;
        return {
            steam_fee: nSteamFee,
            publisher_fee: nPublisherFee,
            fees: nSteamFee + nPublisherFee,
            amount: parseInt(nAmountToSend)
        };
    }

    function readCookie(name) {
        const nameEQ = `${name}=`;
        const ca = document.cookie.split(';');
        for (let i = 0; i < ca.length; i++) {
            let c = ca[i];
            while (c.charAt(0) == ' ') {
                c = c.substring(1, c.length);
            }
            if (c.indexOf(nameEQ) == 0) {
                return decodeURIComponent(c.substring(nameEQ.length, c.length));
            }
        }
        return null;
    }

    function isRetryMessage(message) {
        if (!message) {
            return false;
        }

        const lowerMessage = message.toLowerCase();
        const retryKeywords = [
            'previous action completes',
            'problem listing your item',
            'unable to contact the game\'s item server',
            'item server may be down',
            'temporary connectivity issues'
        ];

        return retryKeywords.some(keyword => lowerMessage.includes(keyword));
    }
    //#endregion

    //#region Logging
    let userScrolled = false;
    const logger = document.createElement('div');
    logger.setAttribute('id', 'logger');

    function updateScroll() {
        if (!userScrolled) {
            const element = document.getElementById('logger');
            element.scrollTop = element.scrollHeight;
        }
    }

    function logDOM(text) {
        logger.appendChild(document.createTextNode(String(text)));
        logger.appendChild(document.createElement('br'));

        // 仅保留最近 1000 行，避免批量操作时 DOM 无限增长。
        while (logger.childNodes.length > 2000) {
            logger.removeChild(logger.firstChild);
        }

        updateScroll();
    }

    function logConsole(text) {
        if (enableConsoleLog) {
            console.log(text);
        }
    }
    //#endregion

    //#region Inventory
    if (currentPage == PAGE_INVENTORY) {

        function onQueueDrain() {
            if (isQueueIdle(itemQueue) && isQueueIdle(sellQueue) && isQueueIdle(scrapQueue) && isQueueIdle(boosterQueue)) {
                if (batchState.waiting > 0) {
                    return;
                }
                removeSpinner();
                finishBatchIfActive();
            }
        }

        function confirmInventoryBatch(confirmOptions, action) {
            showSeeConfirmDialog(confirmOptions).then((confirmed) => {
                if (confirmed && !batchState.active) {
                    action();
                }
            });
        }

        function updateTotals() {
            if ($('#loggerTotal').length == 0) {
                $(logger).parent().append('<div id="loggerTotal"></div>');
            }

            const totals = document.getElementById('loggerTotal');
            totals.innerHTML = '';

            if (totalPriceWithFeesOnMarket > 0) {
                totals.innerHTML += `<div><strong>已上架总额 ${formatPrice(totalPriceWithFeesOnMarket)}，你将收到 ${formatPrice(totalPriceWithoutFeesOnMarket)}。</strong></div>`;
            }
            if (totalScrap > 0) {
                totals.innerHTML += `<div><strong>宝珠总数 ${totalScrap}。</strong></div>`;
            }
        }

        const sellQueue = async.queue(
            (task, next) => {
                if (batchState.stopped) {
                    task.item.queued = null;
                    next();
                    return;
                }

                totalNumberOfProcessedQueueItems++;

                const digits = getNumberOfDigits(totalNumberOfQueuedItems);
                const itemId = task.item.assetid || task.item.id;
                const itemName = task.item.name || task.item.description.name;
                const itemNameWithAmount = task.item.amount == 1 ? itemName : `${task.item.amount}x ${itemName}`;
                const padLeft = `${padLeftZero(`${totalNumberOfProcessedQueueItems}`, digits)} / ${totalNumberOfQueuedItems}`;

                if (!task.customPrice && getSettingWithDefault(SETTING_PRICE_MIN_LIST_PRICE) * 100 >= market.getPriceIncludingFees(task.sellPrice)) {
                    logDOM(`${padLeft} - ${itemNameWithAmount} 因价格低于“最低上架价”设置而未上架。`);
                    $(`#${task.item.appid}_${task.item.contextid}_${itemId}`).css('background', COLOR_PRICE_NOT_CHECKED);
                    if (task.countForBatch) {
                        recordBatchResult('skipped');
                    }
                    next();
                    return;
                }

                market.sellItem(
                    task.item,
                    task.sellPrice,
                    (error, data) => {
                        const success = Boolean(data?.success);
                        const message = data?.message || '';

                        const callback = () => setTimeout(() => next(), getRandomInt(1000, 1500));

                        if (success) {
                            logDOM(`${padLeft} - ${itemNameWithAmount} 已上架，标价 ${formatPrice(market.getPriceIncludingFees(task.sellPrice) * task.item.amount)}，你将收到 ${formatPrice(task.sellPrice * task.item.amount)}。`);
                            $(`#${task.item.appid}_${task.item.contextid}_${itemId}`).css('background', COLOR_SUCCESS);

                            totalPriceWithoutFeesOnMarket += task.sellPrice * task.item.amount;
                            totalPriceWithFeesOnMarket += market.getPriceIncludingFees(task.sellPrice) * task.item.amount;

                            if (task.countForBatch) {
                                recordBatchResult('success');
                            }
                            updateTotals();
                            callback()

                            return;
                        }

                        if (message && isRetryMessage(message)) {
                            logDOM(`${padLeft} - ${itemNameWithAmount} 上架失败，正在重试，原因：${message.charAt(0).toLowerCase()}${message.slice(1)}`);

                            totalNumberOfProcessedQueueItems--;
                            sellQueue.unshift(task);
                            sellQueue.pause();

                            setTimeout(() => sellQueue.resume(), getRandomInt(30000, 45000));
                            callback();

                            return;
                        }

                        logDOM(`${padLeft} - ${itemNameWithAmount} 未能上架到市场${message ? `，原因：${message.charAt(0).toLowerCase()}${message.slice(1)}` : '。'}`);
                        $(`#${task.item.appid}_${task.item.contextid}_${itemId}`).css('background', COLOR_ERROR);
                        if (task.countForBatch) {
                            recordBatchResult('failed');
                        }
                        task.item.queued = null;

                        callback();
                    }
                );
            },
            1
        );

        sellQueue.drain(() => {
            onQueueDrain();
        });

        function sellAllItems() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = [];

                items.forEach((item) => {
                    if (!item.marketable) {
                        return;
                    }

                    filteredItems.push(item);
                });

                if (filteredItems.length == 0) {
                    logDOM('库存中没有可出售的物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认出售全部物品',
                    message: `即将把 ${filteredItems.length} 件可出售物品上架到 Steam 市场。`,
                    note: '将按当前价格设置自动计算价格并上架，可能产生 Steam 市场手续费；操作不可撤销。',
                    confirmText: '开始出售'
                }, () => sellItems(filteredItems));
            });
        }

        function sellAllDuplicateItems() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const marketableItems = [];

                items.forEach((item) => {
                    if (!item.marketable) {
                        return;
                    }

                    marketableItems.push(item);
                });

                const filteredItems = getDuplicateItemEntries(marketableItems);

                if (filteredItems.length == 0) {
                    logDOM('库存中没有可出售的重复物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认出售重复物品',
                    message: `即将出售 ${filteredItems.length} 件重复物品（同类物品仅保留 1 件）。`,
                    note: '将按当前价格设置自动计算价格并上架，可能产生 Steam 市场手续费；操作不可撤销。',
                    confirmText: '开始出售'
                }, () => sellItems(filteredItems));
            });
        }

        function gemAllDuplicateItems() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = getDuplicateItemEntries(items).
                    filter((item) => item.queued == null && canGrindIntoGems(item));

                if (filteredItems.length == 0) {
                    logDOM('库存中没有可分解的重复物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认分解重复物品',
                    message: `即将把 ${filteredItems.length} 件重复物品分解为宝珠。`,
                    note: '分解后物品将永久消失并转化为宝珠，操作不可撤销。',
                    confirmText: '开始分解'
                }, () => {
                    let numberOfQueuedItems = 0;
                    filteredItems.forEach((item) => {
                        item.queued = true;
                        scrapQueue.push(item);
                        numberOfQueuedItems++;
                    });

                    if (numberOfQueuedItems > 0) {
                        beginBatch('gem', '分解宝珠', numberOfQueuedItems);
                        totalNumberOfQueuedItems += numberOfQueuedItems;
                        renderSpinner(`正在处理 ${numberOfQueuedItems} 件物品`);
                    }
                });
            });
        }

        function sellAllCards() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = [];

                items.forEach((item) => {
                    if (!getIsTradingCard(item) || !item.marketable) {
                        return;
                    }

                    filteredItems.push(item);
                });

                if (filteredItems.length == 0) {
                    logDOM('库存中没有可出售的卡牌。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认出售全部卡牌',
                    message: `即将把 ${filteredItems.length} 件可出售的卡牌上架到 Steam 市场。`,
                    note: '将按当前价格设置自动计算价格并上架，可能产生 Steam 市场手续费；操作不可撤销。',
                    confirmText: '开始出售'
                }, () => sellItems(filteredItems));
            });
        }

        function sellAllCrates() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = [];
                items.forEach((item) => {
                    if (!getIsCrate(item) || !item.marketable) {
                        return;
                    }
                    filteredItems.push(item);
                });

                if (filteredItems.length == 0) {
                    logDOM('库存中没有可出售的箱子。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认出售全部箱子',
                    message: `即将把 ${filteredItems.length} 件可出售的箱子物品上架到 Steam 市场。`,
                    note: '将按当前价格设置自动计算价格并上架，可能产生 Steam 市场手续费；操作不可撤销。',
                    confirmText: '开始出售'
                }, () => sellItems(filteredItems));
            });
        }

        let scrapFailedRequests = 0;
        const scrapQueue = async.queue((item, next) => {
            if (batchState.stopped) {
                item.queued = null;
                next();
                return;
            }

            scrapQueueWorker(item, (success) => {
                if (success) {
                    scrapFailedRequests = 0;
                    setTimeout(() => {
                        next();
                    }, 250);
                } else {
                    scrapFailedRequests++;
                    const delay = scrapFailedRequests > 1
                        ? getRandomInt(30000, 45000)
                        : getRandomInt(1000, 1500);
                    if (scrapFailedRequests >= 3) {
                        scrapFailedRequests = 0;
                    }

                    scheduleBatchTimeout(() => next(), delay);
                }
            });
        }, 1);

        scrapQueue.drain(() => {
            onQueueDrain();
        });

        function scrapQueueWorker(item, callback) {
            const itemName = item.name || item.description.name;
            const itemId = item.assetid || item.id;

            market.getGooValue(
                item,
                (err, goo) => {
                    totalNumberOfProcessedQueueItems++;

                    const digits = getNumberOfDigits(totalNumberOfQueuedItems);
                    const padLeft = `${padLeftZero(`${totalNumberOfProcessedQueueItems}`, digits)} / ${totalNumberOfQueuedItems}`;

                    if (err != ERROR_SUCCESS) {
                        logConsole(`Failed to get gems value for ${itemName}`);
                        logDOM(`${padLeft} - ${itemName} 未能分解为宝珠：缺少宝珠数量信息。`);

                        $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_ERROR);
                        item.queued = null;
                        recordBatchResult('failed');
                        return callback(false);
                    }

                    item.goo_value_expected = parseInt(goo.goo_value, 10);

                    market.grindIntoGoo(
                        item,
                        (err) => {
                            if (err != ERROR_SUCCESS) {
                                logConsole(`Failed to turn item into gems for ${itemName}`);
                                logDOM(`${padLeft} - ${itemName} 未能分解为宝珠：未知错误。`);

                                $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_ERROR);
                                item.queued = null;
                                recordBatchResult('failed');
                                return callback(false);
                            }

                            logConsole('============================');
                            logConsole(itemName);
                            logConsole(`Turned into ${goo.goo_value} gems`);
                            logDOM(`${padLeft} - ${itemName} 已分解为 ${item.goo_value_expected} 颗宝珠。`);
                            $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_SUCCESS);

                            totalScrap += item.goo_value_expected;
                            recordBatchResult('success');
                            updateTotals();

                            callback(true);
                        }
                    );
                }
            );
        }

        let boosterFailedRequests = 0;
        const boosterQueue = async.queue((item, next) => {
            if (batchState.stopped) {
                item.queued = null;
                next();
                return;
            }

            boosterQueueWorker(item, (success) => {
                if (success) {
                    boosterFailedRequests = 0;
                    setTimeout(() => {
                        next();
                    }, 250);
                } else {
                    boosterFailedRequests++;
                    const delay = boosterFailedRequests > 1
                        ? getRandomInt(30000, 45000)
                        : getRandomInt(1000, 1500);
                    if (boosterFailedRequests >= 3) {
                        boosterFailedRequests = 0;
                    }

                    scheduleBatchTimeout(() => next(), delay);
                }
            });
        }, 1);

        boosterQueue.drain(() => {
            onQueueDrain();
        });

        function boosterQueueWorker(item, callback) {
            const itemName = item.name || item.description.name;
            const itemId = item.assetid || item.id;

            market.unpackBoosterPack(
                item,
                (err) => {
                    totalNumberOfProcessedQueueItems++;

                    const digits = getNumberOfDigits(totalNumberOfQueuedItems);
                    const padLeft = `${padLeftZero(`${totalNumberOfProcessedQueueItems}`, digits)} / ${totalNumberOfQueuedItems}`;

                    if (err != ERROR_SUCCESS) {
                        logConsole(`Failed to unpack booster pack ${itemName}`);
                        logDOM(`${padLeft} - ${itemName} 未能打开。`);

                        $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_ERROR);
                        item.queued = null;
                        recordBatchResult('failed');
                        return callback(false);
                    }

                    logDOM(`${padLeft} - ${itemName} 已打开。`);
                    $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_SUCCESS);
                    recordBatchResult('success');

                    callback(true);
                }
            );
        }


        // Turns the selected items into gems.
        function turnSelectedItemsIntoGems() {
            if (isBatchBusy()) {
                return;
            }

            const ids = getSelectedItems();

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = [];
                items.forEach((item) => {
                    // Ignored queued items.
                    if (item.queued != null || !canGrindIntoGems(item)) {
                        return;
                    }

                    const itemId = item.assetid || item.id;
                    if (ids.indexOf(itemId) !== -1) {
                        filteredItems.push(item);
                    }
                });

                if (filteredItems.length == 0) {
                    logDOM('没有可分解为宝珠的所选物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认分解所选物品',
                    message: `即将把所选的 ${filteredItems.length} 件物品分解为宝珠。`,
                    note: '分解后物品将永久消失并转化为宝珠，操作不可撤销。',
                    confirmText: '开始分解'
                }, () => {
                    let numberOfQueuedItems = 0;
                    filteredItems.forEach((item) => {
                        item.queued = true;
                        scrapQueue.push(item);
                        numberOfQueuedItems++;
                    });

                    if (numberOfQueuedItems > 0) {
                        beginBatch('gem', '分解宝珠', numberOfQueuedItems);
                        totalNumberOfQueuedItems += numberOfQueuedItems;
                        renderSpinner(`正在处理 ${numberOfQueuedItems} 件物品`);
                    }
                });
            });
        }

        // Unpacks all booster packs.
        function unpackAllBoosterPacks() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = items.filter((item) => item.queued == null && canOpenBooster(item));

                if (filteredItems.length === 0) {
                    logDOM('库存中没有可打开的补充包。');

                    return;
                }

                confirmInventoryBatch({
                    title: '确认打开全部补充包',
                    message: `即将打开库存中的 ${filteredItems.length} 个补充包。`,
                    note: '打开后将获得其中的物品，操作不可撤销。',
                    confirmText: '开始打开'
                }, () => {
                    let numberOfQueuedItems = 0;
                    filteredItems.forEach((item) => {
                        item.queued = true;
                        boosterQueue.push(item);
                        numberOfQueuedItems++;
                    });

                    if (numberOfQueuedItems > 0) {
                        beginBatch('unpack', '打开补充包', numberOfQueuedItems);
                        totalNumberOfQueuedItems += numberOfQueuedItems;
                        renderSpinner(`正在处理 ${numberOfQueuedItems} 件物品`);
                    }
                });
            });
        }

        // Unpacks the selected booster packs.
        function unpackSelectedBoosterPacks() {
            if (isBatchBusy()) {
                return;
            }

            const ids = getSelectedItems();

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const filteredItems = [];
                items.forEach((item) => {
                    // Ignored queued items.
                    if (item.queued != null || !canOpenBooster(item)) {
                        return;
                    }

                    const itemId = item.assetid || item.id;
                    if (ids.indexOf(itemId) !== -1) {
                        filteredItems.push(item);
                    }
                });

                if (filteredItems.length == 0) {
                    logDOM('没有可打开的所选补充包。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认打开所选补充包',
                    message: `即将打开所选的 ${filteredItems.length} 个补充包。`,
                    note: '打开后将获得其中的物品，操作不可撤销。',
                    confirmText: '开始打开'
                }, () => {
                    let numberOfQueuedItems = 0;
                    filteredItems.forEach((item) => {
                        item.queued = true;
                        boosterQueue.push(item);
                        numberOfQueuedItems++;
                    });

                    if (numberOfQueuedItems > 0) {
                        beginBatch('unpack', '打开补充包', numberOfQueuedItems);
                        totalNumberOfQueuedItems += numberOfQueuedItems;
                        renderSpinner(`正在处理 ${numberOfQueuedItems} 件物品`);
                    }
                });
            });
        }

        function sellSelectedItems() {
            if (isBatchBusy()) {
                return;
            }

            getInventorySelectedMarketableItems((items) => {
                if (items.length == 0) {
                    logDOM('没有可出售的所选物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认出售所选物品',
                    message: `即将把所选的 ${items.length} 件物品上架到 Steam 市场。`,
                    note: '将按当前价格设置自动计算价格并上架，可能产生 Steam 市场手续费；操作不可撤销。',
                    confirmText: '开始出售'
                }, () => sellItems(items));
            });
        }

        function canSellSelectedItemsManually(items) {
            // We have to construct an URL like this
            // https://steamcommunity.com/market/multisell?appid=730&contextid=2&items[]=Falchion%20Case&qty[]=100
            const contextid = items[0].contextid;
            let hasInvalidItem = false;

            items.forEach((item) => {
                if (item.contextid != contextid || item.commodity == false) {
                    hasInvalidItem = true;
                }
            });

            return !hasInvalidItem;
        }

        function sellSelectedItemsManually() {
            getInventorySelectedMarketableItems((items) => {
                // We have to construct an URL like this
                // https://steamcommunity.com/market/multisell?appid=730&contextid=2&items[]=Falchion%20Case&qty[]=100

                const appid = items[0].appid;
                const contextid = items[0].contextid;

                const itemsWithQty = {};

                items.forEach((item) => {
                    itemsWithQty[item.market_hash_name] = itemsWithQty[item.market_hash_name] + 1 || 1;
                });

                let itemsString = '';
                for (const itemName in itemsWithQty) {
                    itemsString += `&items[]=${encodeURIComponent(itemName)}&qty[]=${itemsWithQty[itemName]}`;
                }

                const baseUrl = `${window.location.origin}/market/multisell`;
                const redirectUrl = `${baseUrl}?appid=${appid}&contextid=${contextid}${itemsString}`;

                const dialog = unsafeWindow.ShowDialog('Steam 经济增强器', `<iframe frameBorder="0" height="650" width="900" src="${redirectUrl}"></iframe>`);
                dialog.OnDismiss(() => {
                    items.forEach((item) => {
                        const itemId = item.assetid || item.id;
                        $(`#${item.appid}_${item.contextid}_${itemId}`).css('background', COLOR_PENDING);
                    });
                });
            });
        }

        function buildDuplicateItemKey(item) {
            return item.classid != null
                ? `class_${item.classid}`
                : `name_${item.market_hash_name || item.name || item.id}`;
        }

        function getDuplicateCustomPriceError(sampleItem, cents) {
            const sellPrice = market.getPriceBeforeFees(cents, sampleItem);
            if (!(sellPrice > 0)) {
                return '该价格无法计算卖家到手金额，请调整价格。';
            }
            const actualBuyerCents = market.getPriceIncludingFees(sellPrice, sampleItem);
            if (actualBuyerCents !== cents) {
                return `所填价格受手续费取整影响，实际挂单价将变为 ${formatPrice(actualBuyerCents)}，请调整价格。`;
            }
            return null;
        }

        function enqueueCustomPricedDuplicateSelections(duplicateGroups, selections) {
            if (selections == null || selections.length == 0 || isBatchBusy()) {
                return;
            }

            const groupByKey = new Map(duplicateGroups.map((group) => [group.key, group]));
            const tasks = [];

            selections.forEach((selection) => {
                const group = groupByKey.get(selection.key);
                if (group == null) {
                    return;
                }

                const sellPrice = market.getPriceBeforeFees(selection.priceBuyerCents, group.items[0]);
                if (!(sellPrice > 0)) {
                    return;
                }

                group.items.forEach((item) => {
                    if (item.queued != null) {
                        return;
                    }

                    item.queued = true;
                    item.countForBatch = true;
                    tasks.push({ item, sellPrice });
                });
            });

            if (tasks.length == 0) {
                logDOM('没有可出售的重复物品。');
                return;
            }

            beginBatch('sell', '自定义价出售', tasks.length);
            totalNumberOfQueuedItems += tasks.length;
            tasks.forEach((task) => {
                sellQueue.push({
                    item: task.item,
                    sellPrice: task.sellPrice,
                    countForBatch: true,
                    customPrice: true
                });
            });
            renderSpinner(`正在处理 ${tasks.length} 件物品`);
        }

        // 自定义价格批量出售重复物品（同类物品保留 1 件）。
        function openCustomDuplicateSellDialog() {
            if (isBatchBusy()) {
                return;
            }

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const groupsByKey = new Map();

                items.forEach((item) => {
                    if (!item.marketable || item.queued != null) {
                        return;
                    }

                    const key = buildDuplicateItemKey(item);
                    if (!groupsByKey.has(key)) {
                        groupsByKey.set(key, []);
                    }
                    groupsByKey.get(key).push(item);
                });

                const duplicateGroups = [];
                groupsByKey.forEach((entries, key) => {
                    if (entries.length < 2) {
                        return;
                    }

                    const sampleItem = entries[1];
                    duplicateGroups.push({
                        key,
                        name: entries[0].name || entries[0].description.name,
                        count: entries.length - 1,
                        items: entries.slice(1),
                        getPriceError: (cents) => getDuplicateCustomPriceError(sampleItem, cents)
                    });
                });

                duplicateGroups.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

                if (duplicateGroups.length == 0) {
                    showSeeMessageDialog('没有重复物品', '当前库存中没有可出售的重复物品（同类物品至少需要 2 件）。');
                    return;
                }

                showDuplicatePriceDialog(duplicateGroups).then((selections) => {
                    enqueueCustomPricedDuplicateSelections(duplicateGroups, selections);
                });
            });
        }

        // 仅针对库存中当前多选的重复物品自定义价格出售（出售所选的全部同类副本）。
        function openSelectedDuplicateCustomPriceDialog() {
            if (isBatchBusy()) {
                return;
            }

            const selectedIds = new Set(getSelectedItems());

            renderSpinner('正在加载库存物品');

            loadAllInventories().then(() => {
                removeSpinner();

                const items = getInventoryItems();
                const groupsByKey = new Map();

                items.forEach((item) => {
                    if (!item.marketable || item.queued != null) {
                        return;
                    }

                    const itemId = String(item.assetid || item.id);
                    if (!selectedIds.has(itemId)) {
                        return;
                    }

                    const key = buildDuplicateItemKey(item);
                    if (!groupsByKey.has(key)) {
                        groupsByKey.set(key, []);
                    }
                    groupsByKey.get(key).push(item);
                });

                const duplicateGroups = [];
                groupsByKey.forEach((entries, key) => {
                    if (entries.length < 2) {
                        return;
                    }

                    const sampleItem = entries[0];
                    duplicateGroups.push({
                        key,
                        name: entries[0].name || entries[0].description.name,
                        count: entries.length,
                        items: entries,
                        getPriceError: (cents) => getDuplicateCustomPriceError(sampleItem, cents)
                    });
                });

                duplicateGroups.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

                if (duplicateGroups.length == 0) {
                    showSeeMessageDialog('所选物品中没有重复物品', '请先在库存中选中至少 2 件同类的可出售物品。');
                    return;
                }

                showDuplicatePriceDialog(duplicateGroups).then((selections) => {
                    enqueueCustomPricedDuplicateSelections(duplicateGroups, selections);
                });
            });
        }

        // 按当前市场最低出售挂单价格，直接批量出售所选物品。
        function sellSelectedItemsAtMarketPrice() {
            if (isBatchBusy()) {
                return;
            }

            getInventorySelectedMarketableItems((items) => {
                const targets = items.filter((item) => item.queued == null);
                if (targets.length == 0) {
                    logDOM('没有可出售的所选物品。');
                    return;
                }

                confirmInventoryBatch({
                    title: '确认按市场价直接出售所选物品',
                    message: `即将把所选的 ${targets.length} 件物品按当前市场最低出售挂单价格直接上架。`,
                    note: '仅按当前最低出售挂单价格上架；没有出售挂单的物品将跳过；可能产生 Steam 市场手续费，操作不可撤销。',
                    confirmText: '开始出售'
                }, () => runMarketPriceSaleBatch(targets));
            });
        }

        function runMarketPriceSaleBatch(targets) {
            if (isBatchBusy()) {
                return;
            }

            beginBatch('sellMarket', '按市场价出售', targets.length);
            batchState.waiting = 1;
            totalNumberOfQueuedItems += targets.length;
            let index = 0;

            const finishFetchPhase = () => {
                batchState.waiting = 0;
                // 所有物品都被跳过/停止且队列已空闲时立即汇总；否则等待队列 drain。
                onQueueDrain();
            };

            const processNext = () => {
                if (batchState.stopped || request.stopped) {
                    finishFetchPhase();
                    return;
                }

                if (index >= targets.length) {
                    finishFetchPhase();
                    return;
                }

                const item = targets[index++];
                if (item.queued != null) {
                    recordBatchResult('skipped');
                    processNext();
                    return;
                }

                market.getOrderBook(item, true, (error, orderbook) => {
                    if (batchState.stopped || request.stopped) {
                        finishFetchPhase();
                        return;
                    }

                    if (error || orderbook == null || !(orderbook.lowest_sell_order > 0)) {
                        recordBatchResult('skipped');
                        processNext();
                        return;
                    }

                    const sellPrice = market.getPriceBeforeFees(orderbook.lowest_sell_order, item);
                    if (!(sellPrice > 0)) {
                        recordBatchResult('skipped');
                        processNext();
                        return;
                    }

                    item.queued = true;
                    item.countForBatch = true;
                    sellQueue.push({
                        item: item,
                        sellPrice: sellPrice,
                        countForBatch: true,
                        customPrice: true
                    });
                    processNext();
                });
            };

            renderSpinner(`正在处理 ${targets.length} 件物品`);
            processNext();
        }

        function sellItems(items) {
            if (items.length == 0) {
                logDOM('这些物品无法上架到市场……');

                return;
            }

            if (isBatchBusy()) {
                return;
            }

            let numberOfQueuedItems = 0;

            items.forEach((item) => {
                // Ignored queued items.
                if (item.queued != null) {
                    return;
                }

                item.queued = true;
                item.ignoreErrors = false;
                item.countForBatch = true;
                itemQueue.push(item);
                numberOfQueuedItems++;
            });

            if (numberOfQueuedItems > 0) {
                beginBatch('sell', '出售物品', numberOfQueuedItems);
                totalNumberOfQueuedItems += numberOfQueuedItems;

                renderSpinner(`正在处理 ${numberOfQueuedItems} 件物品`);
            }
        }

        let itemFailedRequests = 0;
        const itemQueue = async.queue((item, next) => {
            if (batchState.stopped) {
                item.queued = null;
                next();
                return;
            }

            itemQueueWorker(
                item,
                (success, cached) => {
                    if (success) {
                        itemFailedRequests = 0;
                        setTimeout(() => next(), cached ? 0 : getRandomInt(1000, 1500));
                        return;
                    }

                    if (!item.ignoreErrors) {
                        item.ignoreErrors = true;
                        itemQueue.push(item);
                        itemFailedRequests++;
                        const delay = itemFailedRequests > 1 ? getRandomInt(30000, 45000) : getRandomInt(1000, 1500);
                        if (itemFailedRequests >= 3) {
                            itemFailedRequests = 0;
                        }
                        scheduleBatchTimeout(() => next(), cached ? 0 : delay);
                        return;
                    }

                    itemFailedRequests = 0;
                    item.queued = null;
                    recordBatchResult('failed');
                    setTimeout(() => next(), cached ? 0 : getRandomInt(1000, 1500));
                }
            );
        }, 1);

        itemQueue.drain(() => {
            onQueueDrain();
        });

        function itemQueueWorker(item, callback) {
            const priceInfo = getPriceInformationFromItem(item);

            let failed = 0;
            const itemName = item.name || item.description.name;

            market.getPriceHistory(
                item,
                true,
                (err, history, cachedHistory) => {
                    if (err) {
                        logConsole(`Failed to get price history for ${itemName}`);

                        if (err != ERROR_SUCCESS) {
                            failed += 1;
                        }
                    }

                    market.getOrderBook(
                        item,
                        true,
                        (err, orderbook, cachedListings) => {
                            if (err) {
                                logConsole(`Failed to get order book for ${itemName}`);

                                if (err != ERROR_SUCCESS) {
                                    failed += 1;
                                }
                            }

                            if (failed > 0) {
                                return callback(false, cachedHistory && cachedListings);
                            }

                            if (batchState.stopped) {
                                item.queued = null;
                                return callback(true, cachedHistory && cachedListings);
                            }

                            logConsole('============================');
                            logConsole(itemName);

                            const sellPrice = calculateSellPriceBeforeFees(
                                history,
                                orderbook,
                                true,
                                priceInfo.minPriceBeforeFees,
                                priceInfo.maxPriceBeforeFees
                            );


                            logConsole(`Sell price: ${sellPrice / 100.0} (${market.getPriceIncludingFees(sellPrice) / 100.0})`);

                            sellQueue.push({
                                item: item,
                                sellPrice: sellPrice,
                                countForBatch: item.countForBatch === true
                            });

                            return callback(true, cachedHistory && cachedListings);
                        }
                    );
                }
            );
        }

        batchStopHandlers.push(() => {
            itemQueue.resume();
            sellQueue.resume();
            scrapQueue.resume();
            boosterQueue.resume();
        });

        // Initialize the inventory UI.
        function initializeInventoryUI() {
            const isOwnInventory = unsafeWindow.g_ActiveUser.strSteamId == unsafeWindow.g_steamID;
            updateInventoryUI(isOwnInventory);

            $('.games_list_tabs').on('click', '*', () => {
                updateInventoryUI(isOwnInventory);
            }
            );

            // Ignore selection on other user's inventories.
            if (!isOwnInventory) {
                return;
            }

            // 单击物品即切换选中状态（再点一次取消）；Shift+单击从上次点击项开始连续选中。
            const itemFilter = '.itemHolder:not([style*=none])';
            let lastClickedHolder = null;

            $('#inventories').off('mousedown.seeInventorySelect').on('mousedown.seeInventorySelect', '.itemHolder', function (e) {
                if (e.which && e.which !== 1) {
                    return;
                }

                const $holder = $(this);
                if (!$holder.is(itemFilter)) {
                    return;
                }

                if (e.shiftKey && lastClickedHolder != null) {
                    const $holders = $holder.closest('.inventory_page').find(itemFilter);
                    const anchorIndex = $holders.index(lastClickedHolder);
                    const currentIndex = $holders.index($holder);

                    if (anchorIndex > -1 && currentIndex > -1) {
                        const start = Math.min(anchorIndex, currentIndex);
                        const end = Math.max(anchorIndex, currentIndex);
                        $holders.slice(start, end + 1).addClass('ui-selected');
                    } else {
                        $holder.toggleClass('ui-selected');
                    }
                } else {
                    $holder.toggleClass('ui-selected');
                    lastClickedHolder = $holder;
                }

                updateButtons();
            });

            if (typeof unsafeWindow.CInventory !== 'undefined') {
                const originalSelectItem = unsafeWindow.CInventory.prototype.SelectItem;

                unsafeWindow.CInventory.prototype.SelectItem = function (event, elItem, rgItem) {
                    originalSelectItem.apply(this, arguments);

                    updateButtons();
                    updateInventorySelection(rgItem);
                };
            }
        }

        // Gets the selected items in the inventory.
        function getSelectedItems() {
            const ids = [];
            $('.inventory_ctn').each(function () {
                $(this).find('.inventory_page').each(function () {
                    const inventory_page = this;

                    $(inventory_page).find('.itemHolder.ui-selected:not([style*=none])').each(function () {
                        $(this).find('.item').each(function () {
                            const matches = this.id.match(/_(-?\d+)$/);
                            if (matches) {
                                ids.push(matches[1]);
                            }
                        });
                    });
                });
            });

            return ids;
        }

        // Gets the selected and marketable items in the inventory.
        function getInventorySelectedMarketableItems(callback) {
            const ids = getSelectedItems();

            loadAllInventories().then(() => {
                const items = getInventoryItems();
                const filteredItems = [];

                items.forEach((item) => {
                    if (!item.marketable) {
                        return;
                    }

                    const itemId = item.assetid || item.id;
                    if (ids.indexOf(itemId) !== -1) {
                        filteredItems.push(item);
                    }
                });

                callback(filteredItems);
            });
        }

        // 一次加载、一次遍历，同时更新出售/分解/打开补充包三类按钮文案。
        function updateButtons() {
            const selectedIds = new Set(getSelectedItems());

            loadAllInventories().then(() => {
                const items = getInventoryItems();
                const marketableItems = [];
                let gemItems = 0;
                let boosterPackItems = 0;

                items.forEach((item) => {
                    const itemId = item.assetid || item.id;
                    if (!selectedIds.has(itemId)) {
                        return;
                    }

                    if (item.marketable) {
                        marketableItems.push(item);
                    }
                    if (canGrindIntoGems(item)) {
                        gemItems++;
                    }
                    if (canOpenBooster(item)) {
                        boosterPackItems++;
                    }
                });

                const duplicateCandidateItems = marketableItems.filter((item) => item.queued == null);
                const classCounts = new Map();
                duplicateCandidateItems.forEach((item) => {
                    const key = buildDuplicateItemKey(item);
                    classCounts.set(key, (classCounts.get(key) || 0) + 1);
                });

                let selectedDuplicateItems = 0;
                duplicateCandidateItems.forEach((item) => {
                    if (classCounts.get(buildDuplicateItemKey(item)) >= 2) {
                        selectedDuplicateItems++;
                    }
                });

                const selectedItems = marketableItems.length;
                if (selectedItems == 0) {
                    $('.sell_selected').hide();
                    $('.sell_manual').hide();
                    $('.sell_selected_market_price').hide();
                } else {
                    $('.sell_selected').show();
                    $('.sell_selected > span').text(`出售 ${selectedItems} 件物品`);
                    $('.sell_selected_market_price').show();
                    $('.sell_selected_market_price > span').text(`按市场价出售所选（${selectedItems} 件）`);
                    if (canSellSelectedItemsManually(marketableItems)) {
                        $('.sell_manual').show();
                        $('.sell_manual > span').text(`手动出售 ${selectedItems} 件物品`);
                    } else {
                        $('.sell_manual').hide();
                    }
                }

                if (selectedDuplicateItems == 0) {
                    $('.custom_sell_selected_duplicates').hide();
                } else {
                    $('.custom_sell_selected_duplicates').show();
                    $('.custom_sell_selected_duplicates > span').text(`自定义价出售所选重复物品（${selectedDuplicateItems} 件）`);
                }

                if (gemItems == 0) {
                    $('.turn_into_gems').hide();
                } else {
                    $('.turn_into_gems').show();
                    $('.turn_into_gems > span').text(`将 ${gemItems} 件物品分解为宝珠`);
                }

                if (boosterPackItems == 0) {
                    $('.unpack_selected_booster_packs').hide();
                } else {
                    $('.unpack_selected_booster_packs').show();
                    $('.unpack_selected_booster_packs > span').text(`打开 ${boosterPackItems} 个补充包`);
                }
            });
        }

        function delay(ms) {
            return new Promise(resolve => setTimeout(resolve, ms));
        }

        async function updateInventorySelection(selectedItem) {
            if (getSettingWithDefault(SETTING_QUICK_SELL_BUTTONS) != 1) {
                return;
            }

            const item_info = $(`#iteminfo${unsafeWindow.iActiveSelectView}`);

            if (!item_info.length) {
                return;
            }

            if (item_info.html().indexOf('checkout/sendgift/') > -1) { // Gifts have no market information.
                return;
            }

            let timeDelayed = 0;

            // Wait until item_info is loaded.
            while (timeDelayed < 2500 && item_info.find('a[href^="https://steamcommunity.com/market/listings/"]').length == 0) {
                await delay(100);
                timeDelayed += 100;
            }

            const market_hash_name = getMarketHashName(selectedItem);
            if (market_hash_name == null) {
                return;
            }

            const appid = selectedItem.appid;
            const item = {
                appid: parseInt(appid),
                description: {
                    market_hash_name: market_hash_name
                }
            };

            const isBoosterPack = canOpenBooster(selectedItem) || (selectedItem.name || '').toLowerCase().endsWith('booster pack');
            if (isBoosterPack) {
                const tradingCardsUrl = `/market/search?q=&category_753_Game%5B%5D=tag_app_${selectedItem.market_fee_app}&category_753_item_class%5B%5D=tag_item_class_2&appid=753`;
                const communityHeader = $('h1', item_info).next().find('span').eq(0);
                communityHeader.replaceWith(`<a href="${tradingCardsUrl}"><span>${communityHeader.text()}</span></a>`);
            }

            // Skip unmarketable items
            if (!selectedItem.marketable) {
                return;
            }

            // Ignored queued items.
            if (selectedItem.queued != null) {
                return;
            }

            const marketLink = `https://steamcommunity.com/market/listings/${appid}/${encodeURIComponent(market_hash_name)}`;
            const baseLink = $(`a[href^="${marketLink}"]`, item_info);
            const ownerActions = baseLink.parent().parent();

            market.getOrderBook(
                item,
                false,
                (err, orderbook) => {
                    if (err) {
                        logConsole(`Failed to get order book for ${selectedItem.name || selectedItem.description.name}`);
                        return;
                    }

                    // Ignored queued items.
                    if (selectedItem.queued != null) {
                        return;
                    }

                    const sellRows = (orderbook.sell_order_graph || []).slice(0, 10).map(([price, qty]) =>
                        `<tr><td align="right">${formatPrice(Math.round(price * 100))}</td><td align="right">${qty}</td></tr>`
                    ).join('');

                    const buyRows = (orderbook.buy_order_graph || []).slice(0, 10).map(([price, qty]) =>
                        `<tr><td align="right">${formatPrice(Math.round(price * 100))}</td><td align="right">${qty}</td></tr>`
                    ).join('');

                    const groupMain = $(`<div id="listings_group">
                        <div>
                            <div id="listings_sell">出售</div>
                            <table class="market_commodity_orders_table"><tr><th align="right">价格</th><th align="right">数量</th></tr>${sellRows}</table>
                        </div>
                        <div>
                            <div id="listings_buy">收购</div>
                            <table class="market_commodity_orders_table"><tr><th align="right">价格</th><th align="right">数量</th></tr>${buyRows}</table>
                        </div>
                    </div>`);

                    baseLink.next().append(groupMain);

                    // Generate quick sell buttons.
                    let prices = [];

                    if (orderbook != null && orderbook.highest_buy_order != null) {
                        prices.push(parseInt(orderbook.highest_buy_order));
                    }

                    if (orderbook != null && orderbook.lowest_sell_order != null) {
                        // Transaction volume must be separable into three or more parts (no matter if equal): valve+publisher+seller.
                        if (parseInt(orderbook.lowest_sell_order) > 3) {
                            prices.push(parseInt(orderbook.lowest_sell_order) - 1);
                        }
                        prices.push(parseInt(orderbook.lowest_sell_order));
                    }

                    prices = prices.filter((v, i) => prices.indexOf(v) === i).sort((a, b) => a - b);

                    let buttons = '<div id="price_buttons">';
                    prices.forEach((e) => {
                        buttons += `<a class="item_market_action_button item_market_action_button_green quick_sell" id="quick_sell${e}">
                            <span class="item_market_action_button_edge item_market_action_button_left"></span>
                            <span class="item_market_action_button_contents">${formatPrice(e)}</span>
                            <span class="item_market_action_button_edge item_market_action_button_right"></span>
                            <span class="item_market_action_button_preload"></span>
                        </a>`;
                    });
                    buttons += '</div>';

                    ownerActions.append(buttons);

                    ownerActions.append(`<div id="sell_button" style="display:flex">
                        <input id="quick_sell_input" style="background-color: black;color: white;border: transparent;max-width:65px;text-align:center;" type="number" value="${((orderbook.lowest_sell_order || 0) / 100).toFixed(2)}" step="0.01" />&nbsp;
                        <a class="item_market_action_button item_market_action_button_green quick_sell_custom">
                            <span class="item_market_action_button_edge item_market_action_button_left"></span>
                            <span class="item_market_action_button_contents">➜ 出售</span>
                            <span class="item_market_action_button_edge item_market_action_button_right"></span>
                            <span class="item_market_action_button_preload"></span>
                        </a>
                    </div>`);

                    $('.quick_sell').on(
                        'click',
                        function () {
                            if (isBatchBusy()) {
                                return;
                            }

                            let price = $(this).attr('id').replace('quick_sell', '');
                            price = market.getPriceBeforeFees(price);

                            totalNumberOfQueuedItems++;

                            sellQueue.push({
                                item: selectedItem,
                                sellPrice: price
                            });
                        }
                    );

                    $('.quick_sell_custom').on(
                        'click',
                        () => {
                            if (isBatchBusy()) {
                                return;
                            }

                            let price = $('#quick_sell_input', ownerActions).val() * 100;
                            price = market.getPriceBeforeFees(price);

                            totalNumberOfQueuedItems++;

                            sellQueue.push({
                                item: selectedItem,
                                sellPrice: price
                            });
                        }
                    );
                }
            );
        }

        // Update the inventory UI.
        function updateInventoryUI(isOwnInventory) {
            // Remove previous containers (e.g., when a user changes inventory).
            $('#inventory_sell_buttons').remove();
            $('#see_settings_modal').remove();
            $('#inventory_reload_button').remove();

            $('#see_settings').remove();
            $('#global_action_menu').
                prepend('<span id="see_settings"><a href="javascript:void(0)">⬖ Steam 经济增强器</a></span>');
            $('#see_settings').on('click', '*', () => openSettings());

            const appId = getActiveInventory().m_appid;
            const showMiscOptions = appId == 753;
            const TF2 = appId == 440;

            let buttonsHtml = `
                <a class="btn_green_white_innerfade btn_medium_wide sell_all"><span>出售全部物品</span></a>
                <a class="btn_green_white_innerfade btn_medium_wide sell_all_duplicates"><span>出售全部重复物品</span></a>
                <a class="btn_green_white_innerfade btn_medium_wide custom_sell_duplicates"><span>自定义价出售重复物品</span></a>
                <a class="btn_darkblue_white_innerfade btn_medium_wide cancel_market_listings"><span>一键撤销市场挂单</span></a>
                <a class="btn_green_white_innerfade btn_medium_wide sell_selected" style="display:none"><span>出售所选物品</span></a>
                <a class="btn_green_white_innerfade btn_medium_wide sell_manual" style="display:none"><span>手动出售</span></a>
                <a class="btn_green_white_innerfade btn_medium_wide sell_selected_market_price" style="display:none"><span>按市场价出售所选</span></a>
                <a class="btn_darkblue_white_innerfade btn_medium_wide custom_sell_selected_duplicates" style="display:none"><span>自定义价出售所选重复物品</span></a>
                <div class="see_inventory_hint">提示：单击物品即可选中（再点一次取消）；已选物品显示白框与 ✓ 标记，未选中的会变暗；Shift+单击可连续选中。</div>
            `;

            if (showMiscOptions) {
                buttonsHtml += `
                    <a class="btn_green_white_innerfade btn_medium_wide sell_all_cards"><span>出售全部卡牌</span></a>
                    <div class="see_inventory_buttons">
                        <a class="btn_darkblue_white_innerfade btn_medium_wide turn_into_gems" style="display:none"><span>将所选物品分解为宝珠</span></a>
                        <a class="btn_darkblue_white_innerfade btn_medium_wide unpack_all_booster_packs"><span>打开全部补充包</span></a>
                        <a class="btn_darkblue_white_innerfade btn_medium_wide unpack_selected_booster_packs" style="display:none"><span>打开所选补充包</span></a>
                        <a class="btn_darkblue_white_innerfade btn_medium_wide gem_all_duplicates"><span>将全部重复物品分解为宝珠</span></a>
                    </div>
                `;
            } else if (TF2) {
                buttonsHtml += '<a class="btn_green_white_innerfade btn_medium_wide sell_all_crates"><span>出售全部箱子</span></a>';
            }

            const sellButtons = $(`<div id="inventory_sell_buttons" class="see_inventory_buttons">${buttonsHtml}</div>`);

            const reloadButton =
                $('<a id="inventory_reload_button" class="btn_darkblue_white_innerfade btn_medium_wide reload_inventory" style="margin-right:12px"><span>刷新库存</span></a>');

            const logo = $('#inventory_logos')[0];
            logo.style.height = 'auto';
            logo.style.maxHeight = 'unset';

            $('#inventory_applogo').hide(); // Hide the Steam/game logo, we don't need to see it twice.
            $('#inventory_applogo').after(logger);


            $('#logger').on(
                'scroll',
                () => {
                    const hasUserScrolledToBottom =
                        $('#logger').prop('scrollHeight') - $('#logger').prop('clientHeight') <=
                        $('#logger').prop('scrollTop') + 1;
                    userScrolled = !hasUserScrolledToBottom;
                }
            );

            // Only add buttons on the user's inventory.
            if (isOwnInventory) {
                $('#inventory_applogo').after(sellButtons);

                // Add bindings to sell buttons.
                $('.sell_all').on(
                    'click',
                    '*',
                    () => {
                        sellAllItems();
                    }
                );
                $('.sell_selected').on('click', '*', sellSelectedItems);
                $('.sell_selected_market_price').on('click', '*', sellSelectedItemsAtMarketPrice);
                $('.custom_sell_selected_duplicates').on('click', '*', openSelectedDuplicateCustomPriceDialog);
                $('.sell_all_duplicates').on('click', '*', sellAllDuplicateItems);
                $('.custom_sell_duplicates').on('click', '*', openCustomDuplicateSellDialog);
                $('.cancel_market_listings').on('click', '*', openCancelMarketListingsDialog);
                $('.gem_all_duplicates').on('click', '*', gemAllDuplicateItems);
                $('.sell_manual').on('click', '*', sellSelectedItemsManually);
                $('.sell_all_cards').on('click', '*', sellAllCards);
                $('.sell_all_crates').on('click', '*', sellAllCrates);
                $('.turn_into_gems').on('click', '*', turnSelectedItemsIntoGems);
                $('.unpack_all_booster_packs').on('click', '*', unpackAllBoosterPacks);
                $('.unpack_selected_booster_packs').on('click', '*', unpackSelectedBoosterPacks);

            }

            $('.inventory_rightnav').prepend(reloadButton);
            $('.reload_inventory').on(
                'click',
                '*',
                () => {
                    window.location.reload();
                }
            );

            loadAllInventories().then(() => {
                const updateInventoryPrices = function () {
                    if (getSettingWithDefault(SETTING_INVENTORY_PRICE_LABELS) == 1) {
                        setInventoryPrices(getInventoryItems());
                    }
                };

                // Load after the inventory is loaded.
                updateInventoryPrices();

                $('#pagecontrol_cur').observe(
                    'childlist',
                    () => {
                        updateInventoryPrices();
                    }
                );
            });
        }

        // Loads all inventories.
        async function loadAllInventories() {
            const main = getActiveInventory();

            const childs = Object.values(main.m_rgChildInventories);

            for (const inventory of [...childs, main]) {
                await new Promise((resolve) => inventory.LoadCompleteInventory().done(resolve));
            }
        }

        // Gets the inventory items from the active inventory.
        function getInventoryItems() {
            const arr = [];

            for (const child in getActiveInventory().m_rgChildInventories) {
                for (const key in getActiveInventory().m_rgChildInventories[child].m_rgAssets) {
                    const value = getActiveInventory().m_rgChildInventories[child].m_rgAssets[key];
                    if (typeof value === 'object') {
                        // Merges the description in the normal object, this is done to keep the layout consistent with the market page, which is also flattened.
                        Object.assign(value, value.description);
                        // Includes the id of the inventory item.
                        value['id'] = key;
                        value['assetid'] = key;
                        arr.push(value);
                    }
                }
            }

            // Some inventories (e.g. BattleBlock Theater) do not have child inventories, they have just one.
            for (const key in getActiveInventory().m_rgAssets) {
                const value = getActiveInventory().m_rgAssets[key];
                if (typeof value === 'object') {
                    // Merges the description in the normal object, this is done to keep the layout consistent with the market page, which is also flattened.
                    Object.assign(value, value.description);
                    // Includes the id of the inventory item.
                    value['id'] = key;
                    value['assetid'] = key;
                    arr.push(value);
                }
            }

            return arr;
        }
    }
    //#endregion

    //#region Inventory + Tradeoffer
    if (currentPage == PAGE_INVENTORY || currentPage == PAGE_TRADEOFFER) {

        // Gets the active inventory.
        function getActiveInventory() {
            return unsafeWindow.g_ActiveInventory;
        }

        // Sets the prices for the items.
        function setInventoryPrices(items) {
            inventoryPriceQueue.kill();

            items.forEach((item) => {
                if (!item.marketable) {
                    return;
                }

                if (!$(item.element).is(':visible')) {
                    return;
                }

                inventoryPriceQueue.push(item);
            });
        }

        let inventoryPriceFailedRequests = 0;
        const inventoryPriceQueue = async.queue(
            (item, next) => {
                inventoryPriceQueueWorker(
                    item,
                    (success, cached) => {
                        if (success) {
                            inventoryPriceFailedRequests = 0;
                            setTimeout(() => next(), cached ? 0 : getRandomInt(1000, 1500));
                        } else {
                            if (!item.ignoreErrors) {
                                item.ignoreErrors = true;
                                inventoryPriceQueue.push(item);
                            }

                            inventoryPriceFailedRequests++;

                            const delay = inventoryPriceFailedRequests > 1 ? getRandomInt(30000, 45000) : getRandomInt(1000, 1500);
                            if (inventoryPriceFailedRequests >= 3) {
                                inventoryPriceFailedRequests = 0;
                            }

                            setTimeout(() => next(), cached ? 0 : delay);
                        }
                    }
                );
            },
            1
        );

        function inventoryPriceQueueWorker(item, callback) {
            let failed = 0;
            const itemName = item.name || item.description.name;

            // Only get the market orders here, the history is not important to visualize the current prices.
            market.getOrderBook(
                item,
                true,
                (err, orderbook, cachedListings) => {
                    if (err) {
                        logConsole(`Failed to get order book for ${itemName}`);

                        if (err != ERROR_SUCCESS) {
                            failed += 1;
                        }
                    }

                    if (failed > 0) {
                        return callback(false, cachedListings);
                    }

                    const sellPrice = calculateSellPriceBeforeFees(null, orderbook, false, 0, 65535);

                    const itemPrice = sellPrice == 65535
                        ? '∞'
                        : formatPrice(market.getPriceIncludingFees(sellPrice));

                    const elementName = `${(currentPage == PAGE_TRADEOFFER ? '#item' : '#')}${item.appid}_${item.contextid}_${item.id}`;
                    const element = $(elementName);

                    $('.inventory_item_price', element).remove();
                    element.append(`<span class="inventory_item_price price_${sellPrice == 65535 ? 0 : market.getPriceIncludingFees(sellPrice)}">${itemPrice}</span>`);

                    return callback(true, cachedListings);
                }
            );
        }
    }
    //#endregion

    //#region Market
    if (currentPage == PAGE_MARKET || currentPage == PAGE_MARKET_LISTING) {
        const marketListingsRelistedAssets = [];
        let marketProgressBar;

        function increaseMarketProgressMax() {
            let value = marketProgressBar.max;

            // Reset the progress bar if it already completed
            if (marketProgressBar.value === value) {
                marketProgressBar.value = 0;
                value = 0;
            }

            marketProgressBar.max = value + 1;
            marketProgressBar.removeAttribute('hidden');
        }

        function increaseMarketProgress() {
            marketProgressBar.value += 1;

            if (marketProgressBar.value === marketProgressBar.max) {
                marketProgressBar.setAttribute('hidden', 'true');
            }
        }

        // Match number part from any currency format
        const getPriceValueAsInt = listing =>
            unsafeWindow.GetPriceValueAsInt(
                listing.match(/(?<price>[0-9][0-9 .,]*)/)?.groups?.price ?? 0
            );

        const marketListingsQueue = async.queue((listing, next) => {
            marketListingsQueueWorker(
                listing,
                (success, cached) => {
                    const callback = () => {
                        increaseMarketProgress();
                        next();
                    };

                    if (success) {
                        setTimeout(callback, cached ? 0 : getRandomInt(1000, 1500));
                    } else if (request.stopped) {
                        setTimeout(callback, 0);
                    } else {
                        setTimeout(() => marketListingsQueueWorker(listing, callback), cached ? 0 : getRandomInt(30000, 45000));
                    }
                }
            );
        }, 1);


        function marketListingsQueueWorker(listing, callback) {
            const asset = unsafeWindow.g_rgAssets[listing.appid][listing.contextid][listing.assetid];

            // An asset:
            //{
            // "currency" : 0,
            // "appid" : 753,
            // "contextid" : "6",
            // "id" : "4363079664",
            // "classid" : "2228526061",
            // "instanceid" : "0",
            // "amount" : "1",
            // "status" : 2,
            // "original_amount" : "1",
            // "background_color" : "",
            // "icon_url" : "xx",
            // "icon_url_large" : "xxx",
            // "descriptions" : [{
            //   "value" : "Their dense, shaggy fur conceals the presence of swams of moogamites, purple scaly skin, and more nipples than one would expect."
            //  }
            // ],
            // "tradable" : 1,
            // "owner_actions" : [{
            //   "link" : "http://steamcommunity.com/my/gamecards/443880/",
            //   "name" : "View badge progress"
            //  }, {
            //   "link" : "javascript:GetGooValue( '%contextid%', '%assetid%', 443880, 7, 0 )",
            //   "name" : "Turn into Gems..."
            //  }
            // ],
            // "name" : "Wook",
            // "type" : "Loot Rascals Trading Card",
            // "market_name" : "Wook",
            // "market_hash_name" : "443880-Wook",
            // "market_fee_app" : 443880,
            // "commodity" : 1,
            // "market_tradable_restriction" : 7,
            // "market_marketable_restriction" : 7,
            // "marketable" : 1,
            // "app_icon" : "xxxx",
            // "owner" : 0
            //}

            const market_hash_name = getMarketHashName(asset);
            const appid = listing.appid;

            let listingUI = getListingFromLists(listing.listingid);
            if (listingUI == null) {
                logConsole(`Listing ${listing.listingid} not found in the lists, skipping.`);

                callback(true, true);

                return;
            }

            listingUI = $(listingUI.elm);

            const game_name = asset.type;
            const price = getPriceValueAsInt($('.market_listing_price > span:nth-child(1) > span:nth-child(1)', listingUI).text());

            if (price <= getSettingWithDefault(SETTING_PRICE_MIN_CHECK_PRICE) * 100 || listingUI.hasClass('removing')) {
                $('.market_listing_my_price', listingUI).last().css('background', COLOR_PRICE_NOT_CHECKED);
                $('.market_listing_my_price', listingUI).last().prop('title', '未检查该价格。');
                listingUI.addClass('not_checked');

                return callback(true, true);
            }

            const priceInfo = getPriceInformationFromItem(asset);
            const item = {
                appid: parseInt(appid),
                description: {
                    market_hash_name: market_hash_name
                }
            };

            let failed = 0;

            market.getPriceHistory(
                item,
                true,
                (errorPriceHistory, history, cachedHistory) => {
                    if (errorPriceHistory) {
                        logConsole(`Failed to get price history for ${game_name}`);

                        if (errorPriceHistory != ERROR_SUCCESS) {
                            failed += 1;
                        }
                    }

                    market.getOrderBook(
                        item,
                        true,
                        (errorOrderBook, orderbook, cachedListings) => {
                            if (errorOrderBook) {
                                logConsole(`Failed to get order book for ${game_name}`);

                                if (errorOrderBook != ERROR_SUCCESS) {
                                    failed += 1;
                                }
                            }

                            if (failed > 0) {
                                return callback(false, cachedHistory && cachedListings);
                            }

                            // Shows the highest buy order price on the market listings.
                            // The 'orderbook.highest_buy_order' is not reliable as Steam is caching this value, but it gives some idea for older titles/listings.
                            const highestBuyOrderPrice = orderbook == null || orderbook.highest_buy_order == null
                                ? '-'
                                : formatPrice(orderbook.highest_buy_order);
                            $(
                                '.market_table_value > span:nth-child(1) > span:nth-child(1) > span:nth-child(1)',
                                listingUI
                            ).append(` ➤ <span title="这可能是最高求购价。">${highestBuyOrderPrice
                                }</span>`);

                            logConsole('============================');
                            logConsole(JSON.stringify(listing));
                            logConsole(`${game_name}: ${asset.name}`);
                            logConsole(`Current price: ${price / 100.0}`);

                            // Calculate two prices here, one without the offset and one with the offset.
                            // The price without the offset is required to not relist the item constantly when you have the lowest price (i.e., with a negative offset).
                            // The price with the offset should be used for relisting so it will still apply the user-set offset.

                            const sellPriceWithoutOffset = calculateSellPriceBeforeFees(
                                history,
                                orderbook,
                                false,
                                priceInfo.minPriceBeforeFees,
                                priceInfo.maxPriceBeforeFees
                            );
                            const sellPriceWithOffset = calculateSellPriceBeforeFees(
                                history,
                                orderbook,
                                true,
                                priceInfo.minPriceBeforeFees,
                                priceInfo.maxPriceBeforeFees
                            );

                            const sellPriceWithoutOffsetWithFees = market.getPriceIncludingFees(sellPriceWithoutOffset);

                            logConsole(`Calculated price: ${sellPriceWithoutOffsetWithFees / 100.0} (${sellPriceWithoutOffset / 100.0})`);

                            listingUI.addClass(`price_${sellPriceWithOffset}`);

                            $('.market_listing_my_price', listingUI).last().prop(
                                'title',
                                `最佳价格为 ${formatPrice(sellPriceWithoutOffsetWithFees)}。`
                            );

                            if (sellPriceWithoutOffsetWithFees < price) {
                                logConsole('Sell price is too high.');

                                $('.market_listing_my_price', listingUI).last().
                                    css('background', COLOR_PRICE_EXPENSIVE);
                                listingUI.addClass('overpriced');

                                if (getSettingWithDefault(SETTING_RELIST_AUTOMATICALLY) == 1) {
                                    queueOverpricedItemListing(listing.listingid);
                                }
                            } else if (sellPriceWithoutOffsetWithFees > price) {
                                logConsole('Sell price is too low.');

                                $('.market_listing_my_price', listingUI).last().css('background', COLOR_PRICE_CHEAP);
                                listingUI.addClass('underpriced');
                            } else {
                                logConsole('Sell price is fair.');

                                $('.market_listing_my_price', listingUI).last().css('background', COLOR_PRICE_FAIR);
                                listingUI.addClass('fair');
                            }

                            return callback(true, cachedHistory && cachedListings);
                        }
                    );
                }
            );
        }

        const marketOverpricedQueue = async.queue(
            (item, next) => {
                if (batchState.stopped) {
                    next();
                    return;
                }

                const after = () => {
                    increaseMarketProgress();
                    next();
                };

                marketOverpricedQueueWorker(item, (result) => {
                    if (item.tracked) {
                        if (result === 'success') {
                            recordBatchResult('success');
                        } else if (result === 'failed') {
                            recordBatchResult('failed');
                        } else if (result === 'skipped') {
                            recordBatchResult('skipped');
                        }
                    }

                    if (result === 'success') {
                        setTimeout(after, getRandomInt(1000, 1500));
                        return;
                    }

                    if (result === 'failed' && !batchState.active && !request.stopped) {
                        // 自动重新上架模式（非手动批量）保留一次延迟重试。
                        setTimeout(() => {
                            if (request.stopped) {
                                after();
                                return;
                            }
                            marketOverpricedQueueWorker(item, () => {
                                setTimeout(after, 0);
                            });
                        }, getRandomInt(30000, 45000));
                        return;
                    }

                    setTimeout(after, 0);
                });
            },
            1
        );

        function marketOverpricedQueueWorker(item, callback) {
            const listingElm = getListingElementFromId(item.listing);
            if (listingElm == null) {
                logConsole(`Listing ${item.listing} not found in the lists, skipping.`);

                return callback('skipped');
            }

            market.removeListing(
                item.listing, false,
                (errorRemove) => {
                    if (errorRemove) {
                        $('.actual_content', listingElm).css('background', COLOR_ERROR);
                        return callback('failed');
                    }

                    $('.actual_content', listingElm).css('background', COLOR_PENDING);

                    setTimeout(() => {
                        if (batchState.stopped) {
                            return callback('skipped');
                        }

                        const itemNameHref = $('.market_listing_item_name_link', listingElm).first().attr('href');
                        if (itemNameHref == null) {
                            $('.actual_content', listingElm).css('background', COLOR_ERROR);
                            return callback('failed');
                        }

                        const marketHashNameIndex = itemNameHref.lastIndexOf('/') + 1;
                        const marketHashName = itemNameHref.substring(marketHashNameIndex);
                        const decodedMarketHashName = decodeURIComponent(itemNameHref.substring(marketHashNameIndex));
                        let newAssetId = -1;

                        unsafeWindow.RequestFullInventory(`${market.inventoryUrl + item.appid}/${item.contextid}/`, {}, null, null, (transport) => {
                            if (!(transport.responseJSON && transport.responseJSON.success)) {
                                $('.actual_content', listingElm).css('background', COLOR_ERROR);
                                return callback('failed');
                            }

                            const inventory = transport.responseJSON.rgInventory;

                            for (const child in inventory) {
                                if (marketListingsRelistedAssets.indexOf(child) == -1 && inventory[child].appid == item.appid && (inventory[child].market_hash_name == decodedMarketHashName || inventory[child].market_hash_name == marketHashName)) {
                                    newAssetId = child;
                                    break;
                                }
                            }

                            if (newAssetId == -1) {
                                $('.actual_content', listingElm).css('background', COLOR_ERROR);
                                return callback('failed');
                            }

                            if (batchState.stopped) {
                                return callback('skipped');
                            }

                            item.assetid = newAssetId;
                            marketListingsRelistedAssets.push(newAssetId);

                            market.sellItem(
                                item,
                                item.sellPrice,
                                (errorSell) => {
                                    if (errorSell) {
                                        $('.actual_content', listingElm).css('background', COLOR_ERROR);
                                        return callback('failed');
                                    }

                                    $('.actual_content', listingElm).css('background', COLOR_SUCCESS);

                                    setTimeout(() => {
                                        removeListingFromLists(item.listing);
                                    }, 3000);

                                    return callback('success');
                                }
                            );
                        });
                    }, getRandomInt(1500, 2500)); // Wait a little to make sure the item is returned to inventory.
                }
            );
        }

        function getOverpricedListingTask(listingid) {
            const listingElm = getListingElementFromId(listingid);
            if (listingElm == null) {
                return null;
            }

            const assetInfo = getAssetInfoFromListingId(listingid);
            if (assetInfo == null || assetInfo.appid === undefined) {
                return null;
            }

            let price = -1;
            const items = $(listingElm).attr('class').split(' ');
            for (const i in items) {
                if (items[i].toString().includes('price_')) {
                    price = parseInt(items[i].toString().replace('price_', ''));
                }
            }

            if (price <= 0) {
                return null;
            }

            return {
                listing: listingid,
                assetid: assetInfo.assetid,
                contextid: assetInfo.contextid,
                appid: assetInfo.appid,
                sellPrice: price
            };
        }

        function enqueueOverpricedListing(task, tracked) {
            task.tracked = Boolean(tracked);
            marketOverpricedQueue.push(task);
            increaseMarketProgressMax();
        }

        // Queue an overpriced item listing to be relisted.
        function queueOverpricedItemListing(listingid) {
            const task = getOverpricedListingTask(listingid);
            if (task == null) {
                return false;
            }

            enqueueOverpricedListing(task);
            return true;
        }

        const marketRemoveQueue = async.queue(
            (listingid, next) => {
                if (batchState.stopped) {
                    next();
                    return;
                }

                const after = () => {
                    increaseMarketProgress();
                    next();
                };

                marketRemoveQueueWorker(listingid, (result) => {
                    if (result === 'success') {
                        recordBatchResult('success');
                    } else if (result === 'failed') {
                        recordBatchResult('failed');
                    } else if (result === 'skipped') {
                        recordBatchResult('skipped');
                    }

                    if (result === 'failed' && !batchState.active && !request.stopped) {
                        setTimeout(() => {
                            if (request.stopped) {
                                after();
                                return;
                            }
                            marketRemoveQueueWorker(listingid, () => setTimeout(after, 0));
                        }, getRandomInt(30000, 45000));
                        return;
                    }

                    setTimeout(after, result === 'success' ? getRandomInt(50, 100) : 0);
                });
            },
            1
        );

        function marketRemoveQueueWorker(listingid, callback) {
            const listingElm = getListingElementFromId(listingid);
            if (listingElm == null) {
                logConsole(`Listing ${listingid} not found in the lists, skipping.`);
                return callback('skipped');
            }

            const isBuyOrder = listingElm.id.startsWith('mybuyorder_');

            market.removeListing(
                listingid, isBuyOrder,
                (errorRemove) => {
                    if (errorRemove) {
                        $('.actual_content', listingElm).css('background', COLOR_ERROR);
                        return callback('failed');
                    }

                    $('.actual_content', listingElm).css('background', COLOR_SUCCESS);

                    setTimeout(
                        () => {
                            removeListingFromLists(listingid);

                            if (marketLists.length > 0) {
                                const numberOfListings = marketLists[0].size;
                                if (numberOfListings > 0) {
                                    $('#my_market_selllistings_number').text(numberOfListings.toString());

                                    // This seems identical to the number of sell listings.
                                    $('#my_market_activelistings_number').text(numberOfListings.toString());
                                }
                            }
                        },
                        3000
                    );

                    return callback('success');
                }
            );
        }

        function onMarketBatchDrain() {
            if (isQueueIdle(marketOverpricedQueue) && isQueueIdle(marketRemoveQueue)) {
                finishBatchIfActive();
            }
        }

        marketOverpricedQueue.drain(() => {
            onMarketBatchDrain();
        });

        marketRemoveQueue.drain(() => {
            onMarketBatchDrain();
        });

        batchStopHandlers.push(() => {
            marketOverpricedQueue.resume();
            marketRemoveQueue.resume();
        });

        const marketListingsItemsQueue = async.queue(
            (listing, next) => {
                const callback = () => {
                    increaseMarketProgress();
                    setTimeout(() => next(), getRandomInt(1000, 1500));
                };

                const url = `${window.location.origin}/market/mylistings`

                const options = {
                    method: 'GET',
                    data: {
                        count: 100,
                        start: listing
                    },
                    responseType: 'json'
                };

                request(
                    url,
                    options,
                    (error, data) => {
                        if (error || !data?.success) {
                            callback();
                            return;
                        }

                        const myMarketListings = $('#tabContentsMyActiveMarketListingsRows');

                        const nodes = $.parseHTML(data.results_html);
                        const rows = $('.market_listing_row', nodes);
                        myMarketListings.append(rows);

                        // g_rgAssets
                        unsafeWindow.MergeWithAssetArray(data.assets); // This is a method from Steam.

                        callback();
                    }
                )
            },
            1
        );

        marketListingsItemsQueue.drain(() => {
            const myMarketListings = $('#tabContentsMyActiveMarketListingsRows');
            myMarketListings.checkboxes('range', true);

            // Sometimes the Steam API is returning duplicate entries (especially during item listing), filter these.
            const seen = {};
            $('.market_listing_row', myMarketListings).each(function () {
                const item_id = $(this).attr('id');
                if (seen[item_id]) {
                    $(this).remove();
                } else {
                    seen[item_id] = true;
                }

                // Remove listings awaiting confirmations, they are already listed separately.
                if ($('.item_market_action_button', this).attr('href').toLowerCase().
                    includes('CancelMarketListingConfirmation'.toLowerCase())) {
                    $(this).remove();
                }

                // Remove buy order listings, they are already listed separately.
                if ($('.item_market_action_button', this).attr('href').toLowerCase().
                    includes('CancelMarketBuyOrder'.toLowerCase())) {
                    $(this).remove();
                }
            });

            // Now add the market checkboxes.
            addMarketCheckboxes();

            // Show the listings again, rendering is done.
            removeSpinner();

            myMarketListings.show();

            fillMarketListingsQueue();
        });

        function fillMarketListingsQueue() {
            $('.market_home_listing_table').each(function (e) {

                // Not for popular / new / recently sold items (bottom of page).
                if ($('.my_market_header', $(this)).length == 0) {
                    return;
                }

                // Buy orders and listings confirmations are not grouped like the sell listings, add this so pagination works there as well.
                if (!$(this).attr('id')) {
                    $(this).attr('id', `market-listing-${e}`);

                    $(this).append(`<div class="market_listing_see" id="market-listing-container-${e}"></div>`);
                    $('.market_listing_row', $(this)).appendTo($(`#market-listing-container-${e}`));
                } else {
                    $(this).children().last().addClass('market_listing_see');
                }

                const marketListing = $('.market_listing_see', this).last();
                if (marketListing[0].childElementCount > 0) {
                    addMarketListings(marketListing);
                    sortMarketListings($(this), false, false, true);
                }
            });

            let totalSellOrderPriceBuyer = 0;
            let totalSellOrderPriceSeller = 0;
            let totalSellOrderAmount = 0;

            let totalBuyOrderPrice = 0;
            let totalBuyOrderAmount = 0;

            // Add the listings to the queue to be checked for the price.
            marketLists.flatMap(list => list.items).forEach(item => {
                const isBuyOrder = item.elm.id.startsWith('mbuyorder_') || item.elm.id.startsWith('mybuyorder_');
                const isSellOrder = item.elm.id.startsWith('mylisting_');

                if (isSellOrder) {
                    const listingid = replaceNonNumbers(item.values().market_listing_item_name);
                    const assetInfo = getAssetInfoFromListingId(listingid);

                    if (assetInfo.appid === undefined) {
                        logConsole(`Skipping listing ${listingid} (appid not found)`);
                        return;
                    }

                    totalSellOrderAmount += assetInfo.amount;

                    if (!isNaN(assetInfo.priceBuyer)) {
                        totalSellOrderPriceBuyer += assetInfo.priceBuyer * assetInfo.amount;
                    }
                    if (!isNaN(assetInfo.priceSeller)) {
                        totalSellOrderPriceSeller += assetInfo.priceSeller * assetInfo.amount;
                    }

                    marketListingsQueue.push({
                        listingid,
                        appid: assetInfo.appid,
                        contextid: assetInfo.contextid,
                        assetid: assetInfo.assetid
                    });

                    return;
                }

                if (isBuyOrder) {
                    const listingid = replaceNonNumbers(item.values().market_listing_item_name);
                    const assetInfo = getAssetInfoFromBuyOrderId(listingid);

                    if (assetInfo.amount === undefined) {
                        logConsole(`Skipping listing ${listingid} (amount not found)`);
                        return;
                    }

                    totalBuyOrderAmount += assetInfo.amount;

                    if (!isNaN(assetInfo.price)) {
                        totalBuyOrderPrice += assetInfo.price * assetInfo.amount;
                    }

                    return;
                }

                logConsole(`Skipping item ${item.elm.id} (not a buy or sell order)`);
            });

            if (totalSellOrderAmount > 0) {
                increaseMarketProgressMax();
            }

            $('#my_market_selllistings_number').append(`<span id="my_market_sell_listings_total_amount"> [${totalSellOrderAmount}]</span>`)
                .append(`<span id="my_market_sell_listings_total_price">, ${formatPrice(totalSellOrderPriceBuyer)} ➤ ${formatPrice(totalSellOrderPriceSeller)}</span>`);

            $('#my_market_buylistings_number').append(`<span id="my_market_buy_listings_total_amount"> [${totalBuyOrderAmount}]</span>`)
                .append(`<span id="my_market_buy_listings_total_price">, ${formatPrice(totalBuyOrderPrice)}</span>`);
        }


        // Gets the asset info (appid/contextid/assetid) based on a listingid.
        function getAssetInfoFromListingId(listingid) {
            const listing = getListingFromLists(listingid);
            if (listing == null) {
                return {};
            }

            const actionButton = $('.item_market_action_button', listing.elm).attr('href');
            // Market buy orders have no asset info.
            if (actionButton == null || actionButton.toLowerCase().includes('cancelmarketbuyorder')) {
                return {};
            }

            const priceBuyer = getPriceValueAsInt($('.market_listing_price > span:nth-child(1) > span:nth-child(1)', listing.elm).text());
            const priceSeller = getPriceValueAsInt($('.market_listing_price > span:nth-child(1) > span:nth-child(3)', listing.elm).text());
            const itemIds = actionButton.split(',');
            const appid = replaceNonNumbers(itemIds[2]);
            const contextid = replaceNonNumbers(itemIds[3]);
            const assetid = replaceNonNumbers(itemIds[4]);
            const amount = Number(unsafeWindow.g_rgAssets[appid][contextid][assetid]?.amount ?? 1);
            return {
                appid,
                contextid,
                assetid,
                amount,
                priceBuyer,
                priceSeller
            };
        }

        function getAssetInfoFromBuyOrderId(orderid) {
            const listing = getListingFromLists(orderid);

            if (listing == null) {
                return {};
            }

            if (!listing.elm.id.startsWith('mbuyorder_') && !listing.elm.id.startsWith('mybuyorder_')) {
                return {};
            }

            const amount = parseInt($('.market_listing_buyorder_qty', listing.elm).text().trim());
            const price = getPriceValueAsInt($('.market_listing_price', listing.elm)[0].innerText);

            return { amount, price };
        }

        // Adds market item listings.
        function addMarketListings(market_listing_see) {
            market_listing_see.addClass('list');

            $('.market_listing_table_header', market_listing_see.parent()).
                append('<input class="search" id="market_name_search" placeholder="搜索..." />');

            const options = {
                valueNames: [
                    'market_listing_game_name',
                    'market_listing_item_name_link',
                    'market_listing_price',
                    'market_listing_listed_date',
                    {
                        name: 'market_listing_item_name',
                        attr: 'id'
                    }
                ]
            };

            try {
                const list = new List(market_listing_see.parent().get(0), options);
                list.on('searchComplete', updateMarketSelectAllButton);
                marketLists.push(list);
            } catch (e) {
                console.error(e);
            }
        }

        // Adds checkboxes to market listings.
        function addMarketCheckboxes() {
            $('.market_listing_row').each(function () {
                // Don't add it again, one time is enough.
                if ($('.market_listing_select', this).length == 0) {
                    $('.market_listing_cancel_button', $(this)).append('<div class="market_listing_select">' +
                        '<input type="checkbox" class="market_select_item"/>' +
                        '</div>');

                    $('.market_select_item', this).change(() => {
                        updateMarketSelectAllButton();
                    });
                }
            });
        }

        // Process the market listings.
        function processMarketListings() {
            addMarketCheckboxes();

            if (currentPage == PAGE_MARKET) {
                // Load the market listings.
                let currentCount = 0;
                let totalCount = 0;

                if (typeof unsafeWindow.g_oMyListings !== 'undefined' && unsafeWindow.g_oMyListings != null && unsafeWindow.g_oMyListings.m_cTotalCount != null) {
                    totalCount = unsafeWindow.g_oMyListings.m_cTotalCount;
                } else {
                    totalCount = parseInt($('#my_market_selllistings_number').text());
                }

                if (isNaN(totalCount) || totalCount == 0) {
                    fillMarketListingsQueue();
                    return;
                }

                $('#tabContentsMyActiveMarketListingsRows').html(''); // Clear the default listings.
                $('#tabContentsMyActiveMarketListingsRows').hide(); // Hide all listings until everything has been loaded.

                // Hide Steam's paging controls.
                $('#tabContentsMyActiveMarketListings_ctn').hide();
                $('.market_pagesize_options').hide();

                // Show the spinner so the user knows that something is going on.
                renderSpinner('正在加载市场挂单');

                while (currentCount < totalCount) {
                    marketListingsItemsQueue.push(currentCount);
                    increaseMarketProgressMax();
                    currentCount += 100;
                }
            } else {
                // This is on a market item page.
                $('.market_home_listing_table').each(function () {
                    // Not on 'x requests to buy at y,yy or lower'.
                    if ($('#market_buyorder_info_show_details', $(this)).length > 0) {
                        return;
                    }

                    $(this).children().last().wrap('<div class="market_listing_see"></div>');
                    const marketListing = $('.market_listing_see', this).last();
                    const container = $('.market_listing_row', marketListing)?.parent();

                    if (marketListing[0]?.childElementCount > 0 && container != null && container.length > 0) {
                        addMarketListings(container);
                        sortMarketListings($(this), false, false, true);
                    }
                });

                $('#tabContentsMyActiveMarketListingsRows > .market_listing_row').each(function () {
                    const listingid = $(this).attr('id').replace('mylisting_', '').replace('mybuyorder_', '').replace('mbuyorder_', '');
                    const assetInfo = getAssetInfoFromListingId(listingid);

                    // There's only one item in the g_rgAssets on a market listing page.
                    let existingAsset = null;
                    for (const appid in unsafeWindow.g_rgAssets) {
                        for (const contextid in unsafeWindow.g_rgAssets[appid]) {
                            for (const assetid in unsafeWindow.g_rgAssets[appid][contextid]) {
                                existingAsset = unsafeWindow.g_rgAssets[appid][contextid][assetid];
                                break;
                            }
                        }
                    }

                    // appid and contextid are identical, only the assetid is different for each asset.
                    unsafeWindow.g_rgAssets[assetInfo.appid][assetInfo.contextid][assetInfo.assetid] = existingAsset;
                    marketListingsQueue.push({
                        listingid,
                        appid: assetInfo.appid,
                        contextid: assetInfo.contextid,
                        assetid: assetInfo.assetid
                    });
                    increaseMarketProgressMax();
                });
            }
        }

        // Update the select/deselect all button on the market.
        function updateMarketSelectAllButton() {
            $('.market_listing_buttons').each(function () {
                const selectionGroup = $(this).parent().parent();
                let invert = $('.market_select_item:checked', selectionGroup).length == $('.market_select_item', selectionGroup).length;
                if ($('.market_select_item', selectionGroup).length == 0) { // If there are no items to select, keep it at Select all.
                    invert = false;
                }
                $('.select_all > span', selectionGroup).text(invert ? '取消全选' : '全选');
            });
        }

        // 解析 Steam 市场挂单日期：兼容中文（12月26日 / 2025年12月26日）、ISO 与英文格式。
        function parseListingDate(text) {
            const value = String(text || '').trim();
            if (!value) {
                return null;
            }

            let match = value.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
            if (match != null) {
                return {
                    hasYear: Boolean(match[1]),
                    date: luxon.DateTime.local(match[1] ? parseInt(match[1], 10) : 2000, parseInt(match[2], 10), parseInt(match[3], 10))
                };
            }

            match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
            if (match != null) {
                return {
                    hasYear: true,
                    date: luxon.DateTime.local(parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10))
                };
            }

            const formats = [
                { format: 'd MMM yyyy', hasYear: true },
                { format: 'MMM d, yyyy', hasYear: true },
                { format: 'MMM d yyyy', hasYear: true },
                { format: 'd MMM', hasYear: false },
                { format: 'MMM d', hasYear: false }
            ];
            for (const item of formats) {
                const parsed = luxon.DateTime.fromString(value, item.format, { locale: 'en' });
                if (parsed.isValid) {
                    return { hasYear: item.hasYear, date: parsed };
                }
            }

            return null;
        }

        function getListingDateValue(text, currentMonth, currentYear) {
            const parsed = parseListingDate(text);
            if (parsed == null) {
                return null;
            }

            let year = parsed.hasYear ? parsed.date.year : currentYear;
            if (!parsed.hasYear && parsed.date.month > currentMonth) {
                year -= 1;
            }
            return parsed.date.set({ year }).startOf('day').toMillis();
        }

        // Sort the market listings.
        function sortMarketListings(elem, isPrice, isDateOrQuantity, isName) {
            const list = getListFromContainer(elem);
            if (list == null) {
                logConsole('Invalid parameter, could not find a list matching elem.');
                return;
            }

            // Change sort order (asc/desc).
            let asc = true;

            // (Re)set the asc/desc arrows.
            const arrow_down = '▼';
            const arrow_up = '▲';

            $('.market_listing_table_header > span', elem).each(function () {
                if ($(this).hasClass('market_listing_edit_buttons')) {
                    return;
                }

                if ($(this).text().includes(arrow_up)) {
                    asc = false;
                }

                $(this).text($(this).text().replace(` ${arrow_down}`, '').replace(` ${arrow_up}`, ''));
            });

            let market_listing_selector;
            if (isPrice) {
                market_listing_selector = $('.market_listing_table_header', elem).children().eq(1);
            } else if (isDateOrQuantity) {
                market_listing_selector = $('.market_listing_table_header', elem).children().eq(2);
            } else if (isName) {
                market_listing_selector = $('.market_listing_table_header', elem).children().eq(3);
            }
            market_listing_selector.text(`${market_listing_selector.text()} ${asc ? arrow_up : arrow_down}`);

            if (list.sort == null) {
                return;
            }

            const isBuyOrder = list.list.querySelectorAll('.market_listing_buyorder_qty').length >= 1;

            if (isName) {
                list.sort('', {
                    order: asc ? 'asc' : 'desc',
                    sortFunction: function (a, b) {
                        if (a.values().market_listing_game_name.toLowerCase().
                            localeCompare(b.values().market_listing_game_name.toLowerCase()) ==
                            0) {
                            return a.values().market_listing_item_name_link.toLowerCase().
                                localeCompare(b.values().market_listing_item_name_link.toLowerCase());
                        }
                        return a.values().market_listing_game_name.toLowerCase().
                            localeCompare(b.values().market_listing_game_name.toLowerCase());
                    }
                });
            } else if (isDateOrQuantity) {
                const now = luxon.DateTime.local();
                const currentMonth = now.month;
                const currentYear = now.year;

                if (isBuyOrder) {
                    list.sort('market_listing_buyorder_qty', {
                        order: asc ? 'asc' : 'desc',
                        sortFunction: function (a, b) {
                            const quantityA = a.elm.querySelector('.market_listing_buyorder_qty').innerText;
                            const quantityB = b.elm.querySelector('.market_listing_buyorder_qty').innerText;

                            return quantityA - quantityB;
                        }
                    });
                } else {
                    list.sort('market_listing_listed_date', {
                        order: asc ? 'asc' : 'desc',
                        sortFunction: function (a, b) {
                            const firstValue = getListingDateValue(a.values().market_listing_listed_date, currentMonth, currentYear);
                            const secondValue = getListingDateValue(b.values().market_listing_listed_date, currentMonth, currentYear);

                            if (firstValue == null || secondValue == null) {
                                return 0;
                            }

                            return firstValue - secondValue;
                        }
                    });
                }
            } else if (isPrice) {
                list.sort('market_listing_price', {
                    order: asc ? 'asc' : 'desc',
                    sortFunction: function (a, b) {
                        if (!isBuyOrder) {
                            let listingPriceA = $(a.values().market_listing_price).text();
                            listingPriceA = listingPriceA.substr(0, listingPriceA.indexOf('('));

                            let listingPriceB = $(b.values().market_listing_price).text();
                            listingPriceB = listingPriceB.substr(0, listingPriceB.indexOf('('));

                            const firstPrice = getPriceValueAsInt(listingPriceA);
                            const secondPrice = getPriceValueAsInt(listingPriceB);

                            return firstPrice - secondPrice;
                        } else {
                            const priceA = getPriceValueAsInt(a.elm.querySelector('div:nth-child(3) > span:nth-child(1) > span:nth-child(1)').innerText);
                            const priceB = getPriceValueAsInt(b.elm.querySelector('div:nth-child(3) > span:nth-child(1) > span:nth-child(1)').innerText);

                            return priceA - priceB;
                        }
                    }
                });
            }
        }

        function getListFromContainer(group) {
            for (let i = 0; i < marketLists.length; i++) {
                if (group[0].contains(marketLists[i].listContainer)) {
                    return marketLists[i];
                }
            }
        }

        function getListingFromLists(listingid) {
            // Sometimes listing ids are contained in multiple lists (?), use the last one available as this is the one we're most likely interested in.
            for (let i = marketLists.length - 1; i >= 0; i--) {
                let values = marketLists[i].get('market_listing_item_name', `mylisting_${listingid}_name`);
                if (values != null && values.length > 0) {
                    return values[0];
                }

                values = marketLists[i].get('market_listing_item_name', `mbuyorder_${listingid}_name`);
                if (values != null && values.length > 0) {
                    return values[0];
                }
            }


        }

        function getListingElementFromId(listingid) {
            const listing = getListingFromLists(listingid);
            return listing != null && listing.elm != null ? listing.elm : null;
        }

        function removeListingFromLists(listingid) {
            for (let i = 0; i < marketLists.length; i++) {
                marketLists[i].remove('market_listing_item_name', `mylisting_${listingid}_name`);
                marketLists[i].remove('market_listing_item_name', `mbuyorder_${listingid}_name`);
            }
        }

        marketListingRemovedCallbacks.push((listingid) => {
            const rowEl = document.getElementById(`mylisting_${listingid}`);
            if (rowEl != null) {
                $('.actual_content', rowEl).css('background', COLOR_SUCCESS);
            }
            removeListingFromLists(listingid);
            if (marketLists.length > 0) {
                const numberOfListings = marketLists[0].size;
                if (numberOfListings > 0) {
                    $('#my_market_selllistings_number').text(numberOfListings.toString());
                    $('#my_market_activelistings_number').text(numberOfListings.toString());
                }
            }
        });

        // Initialize the market UI.
        function initializeMarketUI() {
            $('.market_header_text').append('<progress id="see_market_progress" value="1" max="1" hidden>');
            marketProgressBar = document.getElementById('see_market_progress');

            // Sell orders.
            $('.my_market_header').first().append(`<div class="market_listing_buttons">
                <a class="item_market_action_button item_market_action_button_green select_all market_listing_button">
                    <span class="item_market_action_button_contents">全选</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green select_five_from_page market_listing_button">
                    <span class="item_market_action_button_contents">选择 5 件</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green select_twentyfive_from_page market_listing_button">
                    <span class="item_market_action_button_contents">选择 25 件</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green remove_selected market_listing_button">
                    <span class="item_market_action_button_contents">移除所选</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green relist_selected market_listing_button" style="margin-left:auto">
                    <span class="item_market_action_button_contents">重新上架所选</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green relist_overpriced market_listing_button">
                    <span class="item_market_action_button_contents">重新上架定价过高项</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green select_overpriced market_listing_button">
                    <span class="item_market_action_button_contents">选择定价过高项</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green cancel_market_listings market_listing_button">
                    <span class="item_market_action_button_contents">一键撤销挂单</span>
                </a>
            </div>`);

            // Listings confirmations and buy orders.
            $('.my_market_header').slice(1).append(`<div class="market_listing_buttons">
                <a class="item_market_action_button item_market_action_button_green select_all market_listing_button">
                    <span class="item_market_action_button_contents">全选</span>
                </a>
                <a class="item_market_action_button item_market_action_button_green remove_selected market_listing_button">
                    <span class="item_market_action_button_contents">移除所选</span>
                </a>
            </div>`);

            $('.market_listing_table_header').on('click', 'span', function () {
                if ($(this).hasClass('market_listing_edit_buttons') || $(this).hasClass('item_market_action_button_contents')) {
                    return;
                }

                const isPrice = $('.market_listing_table_header', $(this).parent().parent()).children().eq(1).text() == $(this).text();
                const isDate = $('.market_listing_table_header', $(this).parent().parent()).children().eq(2).text() == $(this).text();
                const isName = $('.market_listing_table_header', $(this).parent().parent()).children().eq(3).text() == $(this).text();

                sortMarketListings($(this).parent().parent(), isPrice, isDate, isName);
            });

            $('.select_all').on('click', '*', function () {
                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                const invert = $('.market_select_item:checked', selectionGroup).length == $('.market_select_item', selectionGroup).length;

                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    $('.market_select_item', marketList.matchingItems[i].elm).prop('checked', !invert);
                }

                updateMarketSelectAllButton();
            });

            $('.select_five_from_page').on('click', '*', function () {
                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                let count = 0;
                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if (count == 5) {
                        break;
                    }
                    if (!$('.market_select_item', marketList.matchingItems[i].elm).prop('checked')) {
                        $('.market_select_item', marketList.matchingItems[i].elm).prop('checked', true);
                        count += 1;
                    }
                }

                updateMarketSelectAllButton();
            });

            $('.select_twentyfive_from_page').on('click', '*', function () {
                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                let count = 0;
                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if (count == 25) {
                        break;
                    }
                    if (!$('.market_select_item', marketList.matchingItems[i].elm).prop('checked')) {
                        $('.market_select_item', marketList.matchingItems[i].elm).prop('checked', true);
                        count += 1;
                    }
                }

                updateMarketSelectAllButton();
            });

            $('.select_overpriced').on('click', '*', function () {
                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if ($(marketList.matchingItems[i].elm).hasClass('overpriced')) {
                        $('.market_select_item', marketList.matchingItems[i].elm).prop('checked', true);
                    }
                }

                $('.market_listing_row', selectionGroup).each(function () {
                    if ($(this).hasClass('overpriced')) {
                        $('.market_select_item', $(this)).prop('checked', true);
                    }
                });

                updateMarketSelectAllButton();
            });

            $('.remove_selected').on('click', '*', function () {
                if (isBatchBusy()) {
                    return;
                }

                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                const listingIds = [];
                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if ($('.market_select_item', $(marketList.matchingItems[i].elm)).prop('checked')) {
                        const listingid = replaceNonNumbers(marketList.matchingItems[i].values().market_listing_item_name);
                        if (getListingElementFromId(listingid) != null && !listingIds.includes(listingid)) {
                            listingIds.push(listingid);
                        }
                    }
                }

                if (listingIds.length == 0) {
                    showSeeMessageDialog('未选择挂单', '请先勾选要移除的市场挂单。');
                    return;
                }

                showSeeConfirmDialog({
                    title: '确认移除挂单',
                    message: `即将移除 ${listingIds.length} 个市场挂单（出售挂单或求购单）。`,
                    note: '移除后挂单会立即下架，物品或资金将按 Steam 规则退回；此操作不可撤销。',
                    confirmText: '开始移除'
                }).then((confirmed) => {
                    if (!confirmed) {
                        return;
                    }

                    beginBatch('remove', '移除挂单', listingIds.length);
                    listingIds.forEach((listingid) => {
                        const listingElm = getListingElementFromId(listingid);
                        if (listingElm != null) {
                            $(listingElm).addClass('removing');
                        }
                        marketRemoveQueue.push(listingid);
                        increaseMarketProgressMax();
                    });
                });
            });

            $('.market_relist_auto').change(() => {
                setSetting(SETTING_RELIST_AUTOMATICALLY, $('.market_relist_auto').is(':checked') ? 1 : 0);
            });

            $('.relist_overpriced').on('click', '*', function () {
                if (isBatchBusy()) {
                    return;
                }

                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                const seenIds = new Set();
                const tasks = [];
                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if ($(marketList.matchingItems[i].elm).hasClass('overpriced')) {
                        const listingid = replaceNonNumbers(marketList.matchingItems[i].values().market_listing_item_name);
                        if (seenIds.has(listingid)) {
                            continue;
                        }
                        seenIds.add(listingid);
                        const task = getOverpricedListingTask(listingid);
                        if (task != null) {
                            tasks.push(task);
                        }
                    }
                }

                if (tasks.length == 0) {
                    showSeeMessageDialog('没有可重新上架的挂单', '当前列表中没有可重新上架的定价过高挂单。');
                    return;
                }

                showSeeConfirmDialog({
                    title: '确认重新上架定价过高挂单',
                    message: `即将重新上架 ${tasks.length} 个定价过高的挂单。`,
                    note: '将先移除旧挂单，再按当前价格设置重新上架；可能产生 Steam 市场手续费，且操作不可撤销。',
                    confirmText: '开始重新上架'
                }).then((confirmed) => {
                    if (!confirmed) {
                        return;
                    }

                    beginBatch('relist', '重新上架挂单', tasks.length);
                    tasks.forEach((task) => enqueueOverpricedListing(task, true));
                });
            });

            $('.relist_selected').on('click', '*', function () {
                if (isBatchBusy()) {
                    return;
                }

                const selectionGroup = $(this).parent().parent().parent().parent();
                const marketList = getListFromContainer(selectionGroup);

                if (marketList == null) {
                    return;
                }

                const seenIds = new Set();
                const tasks = [];
                for (let i = 0; i < marketList.matchingItems.length; i++) {
                    if ($(marketList.matchingItems[i].elm) && $('.market_select_item', $(marketList.matchingItems[i].elm)).prop('checked')) {
                        const listingid = replaceNonNumbers(marketList.matchingItems[i].values().market_listing_item_name);
                        if (seenIds.has(listingid)) {
                            continue;
                        }
                        seenIds.add(listingid);
                        const task = getOverpricedListingTask(listingid);
                        if (task != null) {
                            tasks.push(task);
                        }
                    }
                }

                if (tasks.length == 0) {
                    showSeeMessageDialog('没有可重新上架的挂单', '所选项中包含可重新上架的挂单（求购单无法重新上架）。');
                    return;
                }

                showSeeConfirmDialog({
                    title: '确认重新上架所选挂单',
                    message: `即将重新上架所选的 ${tasks.length} 个挂单。`,
                    note: '将先移除旧挂单，再按当前价格设置重新上架；可能产生 Steam 市场手续费，且操作不可撤销。',
                    confirmText: '开始重新上架'
                }).then((confirmed) => {
                    if (!confirmed) {
                        return;
                    }

                    beginBatch('relist', '重新上架挂单', tasks.length);
                    tasks.forEach((task) => enqueueOverpricedListing(task, true));
                });
            });

            $('#see_settings').remove();
            $('#global_action_menu').prepend('<span id="see_settings"><a href="javascript:void(0)">⬖ Steam 经济增强器</a></span>');
            $('#see_settings').on('click', '*', () => openSettings());
            $('.cancel_market_listings').on('click', '*', openCancelMarketListingsDialog);

            processMarketListings();
            initializeMarketHistoryUI();
        }
    }

    // Initialize the market history UI.
    function initializeMarketHistoryUI() {
        // Use jquery-observe (already included in SEE) to listen for AJAX DOM updates
        $('#tabContentsMyMarketHistory').observe('childlist subtree', () => {
            const controlsDiv = $('#tabContentsMyMarketHistory_controls');

            // Ensure the controls exist and we haven't already injected our jumper
            if (controlsDiv.length > 0 && $('#see_page_jump').length === 0) {
                const jumpContainer = $('<span id="see_page_jump"></span>');
                const input = $('<input type="number" min="1" placeholder="页码" />');
                const btn = $('<span class="btn_green_white_innerfade btn_small" style="cursor: pointer;"><span>跳转</span></span>');

                jumpContainer.append(input).append(btn);
                controlsDiv.append(jumpContainer);

                btn.on('click', () => {
                    const targetPage = parseInt(input.val());
                    if (isNaN(targetPage) || targetPage < 1) {
                        return; // Fail silently
                    }
                    const targetIndex = targetPage - 1;

                    if (typeof unsafeWindow.g_oMyHistory !== 'undefined') {
                        unsafeWindow.g_oMyHistory.GoToPage(targetIndex);
                    }
                });

                input.on('keypress', (e) => {
                    if (e.which === 13) { // Enter key
                        btn.click();
                    }
                });
            }
        });
    }
    //#endregion

    //#region Tradeoffers
    if (currentPage == PAGE_TRADEOFFER) {
        // Gets the trade offer's inventory items from the active inventory.
        function getTradeOfferInventoryItems() {
            const arr = [];
            const activeInventory = getActiveInventory();

            // We don't have an active inventory yet.
            if (!activeInventory) {
                return arr;
            }

            for (const child in activeInventory.rgChildInventories) {
                for (const key in activeInventory.rgChildInventories[child].rgInventory) {
                    const value = activeInventory.rgChildInventories[child].rgInventory[key];
                    if (typeof value === 'object') {
                        // Merges the description in the normal object, this is done to keep the layout consistent with the market page, which is also flattened.
                        Object.assign(value, value.description);
                        // Includes the id of the inventory item.
                        value['id'] = key;
                        value['assetid'] = key;
                        arr.push(value);
                    }
                }
            }

            // Some inventories (e.g. BattleBlock Theater) do not have child inventories, they have just one.
            for (const key in activeInventory.rgInventory) {
                const value = activeInventory.rgInventory[key];
                if (typeof value === 'object') {
                    // Merges the description in the normal object, this is done to keep the layout consistent with the market page, which is also flattened.
                    Object.assign(value, value.description);
                    // Includes the id of the inventory item.
                    value['id'] = key;
                    value['assetid'] = key;
                    arr.push(value);
                }
            }

            return arr;
        }

        function sumTradeOfferAssets(assets, user) {
            const total = {};
            let totalPrice = 0;
            for (let i = 0; i < assets.length; i++) {
                const rgItem = user.findAsset(assets[i].appid, assets[i].contextid, assets[i].assetid);

                let text = '';
                if (rgItem != null) {
                    if (rgItem.element) {
                        const inventoryPriceElements = $('.inventory_item_price', rgItem.element);
                        if (inventoryPriceElements.length) {
                            const firstPriceElement = inventoryPriceElements[0];
                            const classes = $(firstPriceElement).attr('class').split(' ');
                            for (const c in classes) {
                                if (classes[c].toString().includes('price_')) {
                                    const price = parseInt(classes[c].toString().replace('price_', ''));
                                    totalPrice += price;
                                }
                            }

                        }
                    }

                    if (rgItem.original_amount != null && rgItem.amount != null) {
                        const originalAmount = parseInt(rgItem.original_amount);
                        const currentAmount = parseInt(rgItem.amount);
                        const usedAmount = originalAmount - currentAmount;
                        text += `${usedAmount.toString()}x `;
                    }

                    text += rgItem.name;

                    if (rgItem.type != null && rgItem.type.length > 0) {
                        text += ` (${rgItem.type})`;
                    }
                } else {
                    text = '未知物品';
                }

                if (text in total) {
                    total[text] = total[text] + 1;
                } else {
                    total[text] = 1;
                }
            }

            const sortable = [];
            for (const item in total) {
                sortable.push([
                    item,
                    total[item]
                ]);
            }

            sortable.sort((a, b) => {
                return a[1] - b[1];
            }).reverse();

            let totalText = `<strong>不同物品数量：${sortable.length}，总价值 ${formatPrice(totalPrice)}<br/><br/></strong>`;
            let totalNumOfItems = 0;
            for (let i = 0; i < sortable.length; i++) {
                totalText += `${sortable[i][1]}x ${escapeHtml(sortable[i][0])}<br/>`;
                totalNumOfItems += sortable[i][1];
            }
            totalText += `<br/><strong>物品总数：${totalNumOfItems}</strong><br/>`;

            return totalText;
        }
    }


    let lastTradeOfferSum = 0;

    function hasLoadedAllTradeOfferItems() {
        for (let i = 0; i < unsafeWindow.g_rgCurrentTradeStatus.them.assets.length; i++) {
            const asset = unsafeWindow.UserThem.findAsset(unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].appid, unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].contextid, unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].assetid);
            if (asset == null) {
                return false;
            }
        }
        for (let i = 0; i < unsafeWindow.g_rgCurrentTradeStatus.me.assets.length; i++) {
            const asset = unsafeWindow.UserYou.findAsset(unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].appid, unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].contextid, unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].assetid);
            if (asset == null) {
                return false;
            }
        }
        return true;

    }

    function initializeTradeOfferUI() {
        if (getSettingWithDefault(SETTING_TRADEOFFER_PRICE_LABELS) == 1) {
            const updateInventoryPrices = function () {
                setInventoryPrices(getTradeOfferInventoryItems());
            };

            const updateInventoryPricesInTrade = function () {
                const items = [];
                for (let i = 0; i < unsafeWindow.g_rgCurrentTradeStatus.them.assets.length; i++) {
                    const asset = unsafeWindow.UserThem.findAsset(unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].appid, unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].contextid, unsafeWindow.g_rgCurrentTradeStatus.them.assets[i].assetid);
                    items.push(asset);
                }
                for (let i = 0; i < unsafeWindow.g_rgCurrentTradeStatus.me.assets.length; i++) {
                    const asset = unsafeWindow.UserYou.findAsset(unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].appid, unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].contextid, unsafeWindow.g_rgCurrentTradeStatus.me.assets[i].assetid);
                    items.push(asset);
                }
                setInventoryPrices(items);
            };

            $('.trade_right > div > div > div > .trade_item_box').observe('childlist subtree', () => {
                if (!hasLoadedAllTradeOfferItems()) {
                    return;
                }

                const currentTradeOfferSum = unsafeWindow.g_rgCurrentTradeStatus.me.assets.length + unsafeWindow.g_rgCurrentTradeStatus.them.assets.length;
                if (lastTradeOfferSum != currentTradeOfferSum) {
                    updateInventoryPricesInTrade();
                }

                lastTradeOfferSum = currentTradeOfferSum;

                $('#trade_offer_your_sum').remove();
                $('#trade_offer_their_sum').remove();

                const your_sum = sumTradeOfferAssets(unsafeWindow.g_rgCurrentTradeStatus.me.assets, unsafeWindow.UserYou);
                const their_sum = sumTradeOfferAssets(unsafeWindow.g_rgCurrentTradeStatus.them.assets, unsafeWindow.UserThem);

                $('div.offerheader:nth-child(1) > div:nth-child(3)').append(`<div class="trade_offer_sum" id="trade_offer_your_sum">${your_sum}</div>`);
                $('div.offerheader:nth-child(3) > div:nth-child(3)').append(`<div class="trade_offer_sum" id="trade_offer_their_sum">${their_sum}</div>`);
            });


            // Load after the inventory is loaded.
            updateInventoryPrices();

            $('#pagecontrol_cur').observe(
                'childlist',
                () => {
                    updateInventoryPrices();
                }
            );
        }

        const appendSelectPageButton = () => {
            $('#inventory_displaycontrols').append(`<div class="trade_offer_buttons">
              <a class="item_market_action_button item_market_action_button_green select_all">
                  <span class="item_market_action_button_contents" style="text-transform:none">全选本页物品</span>
              </a>
          </div>`);

            $('.select_all').on('click', '*', () => {
                $('.inventory_ctn:visible > .inventory_page:visible > .itemHolder:visible').delayedEach(250, (i, it) => {
                    const item = it.rgItem;
                    if (item.is_stackable) {
                        return;
                    }

                    if (!item.tradable) {
                        return;
                    }

                    unsafeWindow.MoveItemToTrade(it);
                });
            });
        }

        // On counter offers, we need to wait until 'Change offer' is pressed
        if (location.pathname !== '/tradeoffer/new/' && location.pathname !== '/tradeoffer/new') {
            $('.modify_trade_offer').one('click', '*', () => {
                appendSelectPageButton();
            });
        } else {
            appendSelectPageButton();
        }
    }
    //#endregion

    //#region Settings
    // 按钱包币种给出的参考价格区间（单位：钱包主币种，填写后仍可手动修改，确认后才保存）。
    const SETTING_PRICE_PRESETS = {
        USD: { normal: [0.05, 2.5], foil: [0.15, 10], misc: [0.05, 10] },
        EUR: { normal: [0.05, 2.5], foil: [0.15, 10], misc: [0.05, 10] },
        GBP: { normal: [0.05, 2], foil: [0.15, 10], misc: [0.05, 8] },
        CNY: { normal: [0.3, 20], foil: [1, 100], misc: [0.3, 80] },
        HKD: { normal: [0.5, 20], foil: [1, 100], misc: [0.5, 80] },
        TWD: { normal: [2, 100], foil: [5, 500], misc: [2, 400] },
        JPY: { normal: [10, 500], foil: [30, 2000], misc: [10, 1500] },
        KRW: { normal: [100, 5000], foil: [300, 20000], misc: [100, 15000] }
    };

    function openSettings() {
        const price_options = $(`<div id="see_settings_modal">
            <div>
                价格计算方式：&nbsp;
                <select id="${SETTING_PRICE_ALGORITHM}">
                    <option value="1"${getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 1 ? 'selected="selected"' : ''}>历史均价与最低出售挂单中的较高者</option>
                    <option value="2" ${getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 2 ? 'selected="selected"' : ''}>最低出售挂单</option>
                    <option value="3" ${getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 3 ? 'selected="selected"' : ''}>当前最高求购价或最低出售挂单</option>
                    <option value="4" ${getSettingWithDefault(SETTING_PRICE_ALGORITHM) == 4 ? 'selected="selected"' : ''}>仅使用历史均价</option>
                </select>
            </div>
            <div style="margin-top:6px;">
                计算历史均价所用的时间范围（小时）：&nbsp;
                <input type="number" min="0" step="2" id="${SETTING_PRICE_HISTORY_HOURS}" value=${getSettingWithDefault(SETTING_PRICE_HISTORY_HOURS)}>
            </div>
            <div style="margin-top:6px;">
                在计算出的价格上增加的金额（仍受最低/最高价限制）：&nbsp;
                <input type="number" step="0.01" id="${SETTING_PRICE_OFFSET}" value=${getSettingWithDefault(SETTING_PRICE_OFFSET)}>
            </div>
            <div style="margin-top:6px">
                当最低出售挂单数量很少时，改用第二低出售挂单：&nbsp;
                <input type="checkbox" id="${SETTING_PRICE_IGNORE_LOWEST_Q}" ${getSettingWithDefault(SETTING_PRICE_IGNORE_LOWEST_Q) == 1 ? 'checked' : ''}>
            </div>
            <div style="margin-top:6px;">
                不检查价格低于或等于以下数值的挂单：&nbsp;
                <input type="number" step="0.01" id="${SETTING_PRICE_MIN_CHECK_PRICE}" value=${getSettingWithDefault(SETTING_PRICE_MIN_CHECK_PRICE)}>
            </div>
            <div style="margin-top:6px;">
                不上架价格低于或等于以下数值的物品：&nbsp;
                <input type="number" step="0.01" id="${SETTING_PRICE_MIN_LIST_PRICE}" value=${getSettingWithDefault(SETTING_PRICE_MIN_LIST_PRICE)}>
            </div>
            <div style="margin-top:24px">
                在库存中显示价格标签：&nbsp;
                <input type="checkbox" id="${SETTING_INVENTORY_PRICE_LABELS}" ${getSettingWithDefault(SETTING_INVENTORY_PRICE_LABELS) == 1 ? 'checked' : ''}>
            </div>
            <div style="margin-top:6px">
                在交易报价中显示价格标签：&nbsp;
                <input type="checkbox" id="${SETTING_TRADEOFFER_PRICE_LABELS}" ${getSettingWithDefault(SETTING_TRADEOFFER_PRICE_LABELS) == 1 ? 'checked' : ''}>
            </div>
            <div style="margin-top:6px">
                显示快速出售信息与按钮：&nbsp;
                <input type="checkbox" id="${SETTING_QUICK_SELL_BUTTONS}" ${getSettingWithDefault(SETTING_QUICK_SELL_BUTTONS) == 1 ? 'checked' : ''}>
            </div>
            <div style="margin-top:24px;">
                普通卡牌价格：最低&nbsp;
                <input type="number" step="0.01" id="${SETTING_MIN_NORMAL_PRICE}" value=${getSettingWithDefault(SETTING_MIN_NORMAL_PRICE)}>
                &nbsp;最高&nbsp;
                <input type="number" step="0.01" id="${SETTING_MAX_NORMAL_PRICE}" value=${getSettingWithDefault(SETTING_MAX_NORMAL_PRICE)}>
            </div>
            <div style="margin-top:6px;">
                闪亮卡牌（Foil）价格：最低&nbsp;
                <input type="number" step="0.01" id="${SETTING_MIN_FOIL_PRICE}" value=${getSettingWithDefault(SETTING_MIN_FOIL_PRICE)}>
                &nbsp;最高&nbsp;
                <input type="number" step="0.01" id="${SETTING_MAX_FOIL_PRICE}" value=${getSettingWithDefault(SETTING_MAX_FOIL_PRICE)}>
            </div>
            <div style="margin-top:6px;">
                其他物品价格：最低&nbsp;
                <input type="number" step="0.01" id="${SETTING_MIN_MISC_PRICE}" value=${getSettingWithDefault(SETTING_MIN_MISC_PRICE)}>
                &nbsp;最高&nbsp;
                <input type="number" step="0.01" id="${SETTING_MAX_MISC_PRICE}" value=${getSettingWithDefault(SETTING_MAX_MISC_PRICE)}>
            </div>
            <div style="margin-top:6px;">
                自动重新上架定价过高的挂单（库存较多时较慢）：&nbsp;
                <input id="${SETTING_RELIST_AUTOMATICALLY}" class="market_relist_auto" type="checkbox" ${getSettingWithDefault(SETTING_RELIST_AUTOMATICALLY) == 1 ? 'checked' : ''}>
            </div>
            <div style="margin-top:16px; display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                <a href="javascript:void(0)" id="see_settings_fill_preset" class="btn_green_white_innerfade btn_small"><span>填入推荐价格区间（${escapeHtml(currencyCode || 'USD')}）</span></a>
                <a href="javascript:void(0)" id="see_settings_restore_defaults" class="btn_darkblue_white_innerfade btn_small"><span>恢复默认设置</span></a>
                <span id="see_settings_hint" style="color:#8f98a0; font-size:12px;"></span>
            </div>
        </div>`);

        const fillSettingValue = (id, value) => {
            $(`#${id}`, price_options).val(value);
        };
        const fillSettingChecked = (id, value) => {
            $(`#${id}`, price_options).prop('checked', value == 1);
        };

        price_options.on('click', '#see_settings_fill_preset', () => {
            const code = String(currencyCode || 'USD').toUpperCase();
            const preset = SETTING_PRICE_PRESETS[code] || SETTING_PRICE_PRESETS.USD;
            fillSettingValue(SETTING_MIN_NORMAL_PRICE, preset.normal[0]);
            fillSettingValue(SETTING_MAX_NORMAL_PRICE, preset.normal[1]);
            fillSettingValue(SETTING_MIN_FOIL_PRICE, preset.foil[0]);
            fillSettingValue(SETTING_MAX_FOIL_PRICE, preset.foil[1]);
            fillSettingValue(SETTING_MIN_MISC_PRICE, preset.misc[0]);
            fillSettingValue(SETTING_MAX_MISC_PRICE, preset.misc[1]);
            $('#see_settings_hint', price_options).text(`已填入 ${code} 参考区间（点“确定”后保存）。`);
        });

        price_options.on('click', '#see_settings_restore_defaults', () => {
            fillSettingValue(SETTING_PRICE_ALGORITHM, settingDefaults[SETTING_PRICE_ALGORITHM]);
            fillSettingValue(SETTING_PRICE_HISTORY_HOURS, settingDefaults[SETTING_PRICE_HISTORY_HOURS]);
            fillSettingValue(SETTING_PRICE_OFFSET, settingDefaults[SETTING_PRICE_OFFSET]);
            fillSettingValue(SETTING_PRICE_MIN_CHECK_PRICE, settingDefaults[SETTING_PRICE_MIN_CHECK_PRICE]);
            fillSettingValue(SETTING_PRICE_MIN_LIST_PRICE, settingDefaults[SETTING_PRICE_MIN_LIST_PRICE]);
            fillSettingValue(SETTING_MIN_NORMAL_PRICE, settingDefaults[SETTING_MIN_NORMAL_PRICE]);
            fillSettingValue(SETTING_MAX_NORMAL_PRICE, settingDefaults[SETTING_MAX_NORMAL_PRICE]);
            fillSettingValue(SETTING_MIN_FOIL_PRICE, settingDefaults[SETTING_MIN_FOIL_PRICE]);
            fillSettingValue(SETTING_MAX_FOIL_PRICE, settingDefaults[SETTING_MAX_FOIL_PRICE]);
            fillSettingValue(SETTING_MIN_MISC_PRICE, settingDefaults[SETTING_MIN_MISC_PRICE]);
            fillSettingValue(SETTING_MAX_MISC_PRICE, settingDefaults[SETTING_MAX_MISC_PRICE]);
            fillSettingChecked(SETTING_PRICE_IGNORE_LOWEST_Q, settingDefaults[SETTING_PRICE_IGNORE_LOWEST_Q]);
            fillSettingChecked(SETTING_INVENTORY_PRICE_LABELS, settingDefaults[SETTING_INVENTORY_PRICE_LABELS]);
            fillSettingChecked(SETTING_TRADEOFFER_PRICE_LABELS, settingDefaults[SETTING_TRADEOFFER_PRICE_LABELS]);
            fillSettingChecked(SETTING_QUICK_SELL_BUTTONS, settingDefaults[SETTING_QUICK_SELL_BUTTONS]);
            fillSettingChecked(SETTING_RELIST_AUTOMATICALLY, settingDefaults[SETTING_RELIST_AUTOMATICALLY]);
            $('#see_settings_hint', price_options).text('已填入默认设置（点“确定”后保存）。');
        });

        unsafeWindow.ShowConfirmDialog('Steam 经济增强器', price_options).done(() => {
            setSetting(SETTING_MIN_NORMAL_PRICE, $(`#${SETTING_MIN_NORMAL_PRICE}`, price_options).val());
            setSetting(SETTING_MAX_NORMAL_PRICE, $(`#${SETTING_MAX_NORMAL_PRICE}`, price_options).val());
            setSetting(SETTING_MIN_FOIL_PRICE, $(`#${SETTING_MIN_FOIL_PRICE}`, price_options).val());
            setSetting(SETTING_MAX_FOIL_PRICE, $(`#${SETTING_MAX_FOIL_PRICE}`, price_options).val());
            setSetting(SETTING_MIN_MISC_PRICE, $(`#${SETTING_MIN_MISC_PRICE}`, price_options).val());
            setSetting(SETTING_MAX_MISC_PRICE, $(`#${SETTING_MAX_MISC_PRICE}`, price_options).val());
            setSetting(SETTING_PRICE_OFFSET, $(`#${SETTING_PRICE_OFFSET}`, price_options).val());
            setSetting(SETTING_PRICE_MIN_CHECK_PRICE, $(`#${SETTING_PRICE_MIN_CHECK_PRICE}`, price_options).val());
            setSetting(SETTING_PRICE_MIN_LIST_PRICE, $(`#${SETTING_PRICE_MIN_LIST_PRICE}`, price_options).val())
            setSetting(SETTING_PRICE_ALGORITHM, $(`#${SETTING_PRICE_ALGORITHM}`, price_options).val());
            setSetting(SETTING_PRICE_IGNORE_LOWEST_Q, $(`#${SETTING_PRICE_IGNORE_LOWEST_Q}`, price_options).prop('checked') ? 1 : 0);
            setSetting(SETTING_PRICE_HISTORY_HOURS, $(`#${SETTING_PRICE_HISTORY_HOURS}`, price_options).val());
            setSetting(SETTING_RELIST_AUTOMATICALLY, $(`#${SETTING_RELIST_AUTOMATICALLY}`, price_options).prop('checked') ? 1 : 0);
            setSetting(SETTING_INVENTORY_PRICE_LABELS, $(`#${SETTING_INVENTORY_PRICE_LABELS}`, price_options).prop('checked') ? 1 : 0);
            setSetting(SETTING_TRADEOFFER_PRICE_LABELS, $(`#${SETTING_TRADEOFFER_PRICE_LABELS}`, price_options).prop('checked') ? 1 : 0);
            setSetting(SETTING_QUICK_SELL_BUTTONS, $(`#${SETTING_QUICK_SELL_BUTTONS}`, price_options).prop('checked') ? 1 : 0);

            window.location.reload();
        });
    }
    //#endregion

    //#region UI
    injectCss(`
        .ui-selected { outline: 2px dashed #FFFFFF; }
        .itemHolder { transition: opacity 0.12s ease; }
        #inventories:has(.itemHolder.ui-selected) .itemHolder:not(.ui-selected) { opacity: 0.35; filter: saturate(0.5); }
        .itemHolder.ui-selected { position: relative; outline: 3px solid #FFFFFF !important; outline-offset: -3px; background: rgba(255, 255, 255, 0.22) !important; box-shadow: 0 0 0 2px #1b2838, 0 0 12px 2px rgba(255, 255, 255, 0.9) !important; z-index: 5; }
        .itemHolder.ui-selected::after { content: '✓'; position: absolute; top: 0; right: 0; z-index: 20; width: 22px; height: 22px; line-height: 22px; text-align: center; background: #FFFFFF; color: #1b2838; font-size: 15px; font-weight: 700; border-radius: 0 0 0 8px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7); pointer-events: none; }
        #logger { color: #767676; font-size: 12px;margin-top:16px; max-height: 200px; overflow-y: auto; }
        .trade_offer_sum { color: #767676; font-size: 12px; margin-top:8px; user-select: text; }
        .trade_offer_buttons { margin-top: 12px; }
        .market_commodity_orders_table { font-size:12px; font-family: "Motiva Sans", Sans-serif; font-weight: 300; }
        .market_commodity_orders_table th { padding-left: 10px; }
        #listings_group { display: flex; justify-content: space-between; margin-bottom: 8px; }
        #listings_sell { text-align: right; color: #589328; font-weight:600; }
        #listings_buy { text-align: right; color: #589328; font-weight:600; }
        .market_listing_my_price { height: 50px; padding-right:6px; }
        .market_listing_edit_buttons.actual_content { width:276px; transition-property: background-color, border-color; transition-timing-function: linear; transition-duration: 0.5s;}
        .market_listing_buttons { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 6px; padding: 5px; background: rgba(0, 0, 0, 0.4); }
        .market_listing_label_right { float:right; font-size:12px; margin-top:1px; }
        .market_listing_select { position: absolute; top: 16px;right: 10px; display: flex; }
        #market_listing_relist { vertical-align: middle; position: relative; bottom: -1px; right: 2px; }
        .pick_and_sell_button > a { vertical-align: middle; }
        .market_relist_auto { margin-bottom: 8px;  }
        .market_relist_auto_label { margin-right: 6px; }
        .quick_sell { margin-right: 4px; }

        .spinner {margin:10px auto;width:50px;height:40px;text-align:center;font-size:10px;}
        .spinner > div {background-color:#ccc;height:100%;width:6px;display:inline-block;animation:sk-stretchdelay 1.2s infinite ease-in-out}
        .spinner .rect2 {animation-delay:-1.1s}
        .spinner .rect3 {animation-delay:-1s}
        .spinner .rect4 {animation-delay:-.9s}
        .spinner .rect5 {animation-delay:-.8s}
        @keyframes sk-stretchdelay {
            0%,40%,100% {transform:scaleY(0.4);}
            20% {transform:scaleY(1.0);}
        }

        #market_name_search { float: right; background: rgba(0, 0, 0, 0.25); color: white; border: none;height: 25px; padding-left: 6px;}
        .price_option_price { width: 100px }
        .inventory_item_price { top: 0px;position: absolute;right: 0;background: #3571a5;padding: 2px;color: white; font-size:11px; border: 1px solid #666666;}

        .see_inventory_buttons {display:flex;flex-wrap:wrap;gap:10px;align-items:start;}
        .see_inventory_buttons > .see_inventory_buttons, .see_inventory_buttons > #inventory_items_spinner {flex-basis: 100%;}
        .see_inventory_hint { flex-basis: 100%; color: #8f98a0; font-size: 12px; margin-top: 2px; }
        #see_market_progress { display: block; width: 50%; height: 20px; }
        #see_market_progress[hidden] { visibility: hidden; }

        #see_settings { background: #26566c; margin-right: 10px; height: 24px; line-height:24px; display:inline-block; padding: 0px 6px; }
        #see_settings_modal select, #see_settings_modal input[type="number"] { background-color: black; color: white; border: transparent; padding: 4px 8px; }
        #see_settings_modal input[type="number"] { width: 100px; }
        #see_settings_modal input[type="checkbox"] { width: 16px; height: 16px; vertical-align: middle; accent-color: #000; }

        #see_page_jump { margin-left: 15px; display: inline-block; }
        #see_page_jump > input { width: 60px; margin-right: 8px; background-color: #1b2838; color: #fff; border: 1px solid #4582a5; padding: 2px 5px; }

        .see_modal_overlay { position: fixed; inset: 0; z-index: 100000; background: rgba(0, 0, 0, 0.65); display: flex; align-items: center; justify-content: center; padding: 16px; }
        .see_modal { width: 100%; max-width: 420px; background: #1b2838; color: #c7d5e0; border: 1px solid #2a475e; border-radius: 4px; box-shadow: 0 8px 30px rgba(0, 0, 0, 0.5); padding: 18px; font-family: "Motiva Sans", Arial, sans-serif; }
        .see_modal_title { font-size: 18px; font-weight: 600; color: #ffffff; margin-bottom: 10px; }
        .see_modal_message { font-size: 14px; line-height: 1.6; color: #c7d5e0; word-break: break-word; }
        .see_modal_note { font-size: 12px; line-height: 1.5; color: #8f98a0; margin-top: 8px; }
        .see_modal_actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
        .see_modal_button { cursor: pointer; border: none; border-radius: 2px; padding: 8px 16px; font-size: 14px; color: #ffffff; }
        .see_modal_button_primary { background: #3571a5; }
        .see_modal_button_secondary { background: #3d4450; }
        .see_modal_button_danger { background: #a94b42; }
        .see_modal_button:hover { filter: brightness(1.12); }
        .see_modal_button_small { padding: 6px 10px; font-size: 12px; }

        .see_modal_wide { max-width: 760px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; }
        .see_modal_wide .see_modal_message { flex: 0 0 auto; }
        .see_dup_toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; flex: 0 0 auto; }
        .see_dup_bulk_label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #c7d5e0; }
        .see_dup_bulk_price, .see_dup_price { background: #0e1621; border: 1px solid #2a475e; border-radius: 2px; color: #ffffff; padding: 6px 8px; font-size: 13px; box-sizing: border-box; }
        .see_dup_bulk_price { width: 120px; }
        .see_dup_table { margin-top: 12px; border: 1px solid #2a475e; border-radius: 3px; overflow: hidden; display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
        .see_dup_header, .see_dup_row { display: grid; grid-template-columns: 24px minmax(0, 1fr) 68px 150px; gap: 8px; align-items: center; padding: 8px 10px; }
        .see_dup_header { background: #16202b; color: #8f98a0; font-size: 12px; flex: 0 0 auto; }
        .see_dup_rows { overflow-y: auto; min-height: 0; flex: 1 1 auto; max-height: min(42vh, 340px); }
        .see_dup_row { border-top: 1px solid #223447; font-size: 13px; color: #c7d5e0; }
        .see_dup_row:hover { background: rgba(255, 255, 255, 0.04); }
        .see_dup_check { width: 15px; height: 15px; accent-color: #3571a5; cursor: pointer; }
        .see_dup_name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .see_dup_count { color: #8f98a0; font-size: 12px; white-space: nowrap; }
        .see_dup_price { width: 100%; }
        .see_dup_price_invalid { border-color: #c94c43 !important; box-shadow: 0 0 0 1px rgba(201, 76, 67, 0.4); }
        .see_dup_hint { font-size: 12px; color: #d6a84b; min-height: 16px; margin-top: 6px; }
        .see_dup_hint:empty { display: none; }
        .see_dup_footer { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; flex: 0 0 auto; }
        .see_dup_summary { font-size: 12px; color: #c7d5e0; }
        .see_dup_actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; flex: 0 0 auto; }

        .see_cancel_toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 12px; flex: 0 0 auto; }
        .see_cancel_mode_label { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: #c7d5e0; cursor: pointer; }
        .see_cancel_mode_label input { accent-color: #3571a5; cursor: pointer; }
        .see_cancel_search { background: #0e1621; border: 1px solid #2a475e; border-radius: 2px; color: #ffffff; padding: 6px 8px; font-size: 12px; width: 200px; max-width: 100%; box-sizing: border-box; margin-left: auto; }
        .see_cancel_search::placeholder { color: #6f7d8c; }
        .see_cancel_header, .see_cancel_row { grid-template-columns: 24px minmax(0, 1fr) 100px; }
        .see_cancel_item { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .see_dup_game_name { color: #8f98a0; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .see_cancel_loading { margin-top: 14px; padding: 26px 10px; text-align: center; color: #8f98a0; font-size: 13px; background: rgba(0, 0, 0, 0.18); border: 1px dashed #2a475e; border-radius: 3px; }
        .see_modal_button:disabled { opacity: 0.45; cursor: not-allowed; filter: none; }

        .see_batch_bar { position: fixed; right: 16px; bottom: 16px; z-index: 99999; max-width: min(520px, calc(100vw - 32px)); display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: rgba(23, 35, 48, 0.96); border: 1px solid #2a475e; border-radius: 4px; color: #c7d5e0; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45); font-family: "Motiva Sans", Arial, sans-serif; }
        .see_batch_bar[hidden] { display: none; }
        .see_batch_bar_text { font-size: 12px; line-height: 1.5; word-break: break-word; }
        .see_batch_button { cursor: pointer; border: none; border-radius: 2px; padding: 6px 10px; font-size: 12px; color: #ffffff; white-space: nowrap; }
        .see_batch_stop { background: #a94b42; }
        .see_batch_close { background: #3d4450; }
        .see_batch_bar.see_batch_done { border-color: #407736; }
        .see_batch_bar.see_batch_stopped { border-color: #908F44; }

        .see_request_stopped_notice { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 100001; display: flex; align-items: center; gap: 12px; padding: 10px 14px; background: #8A4243; color: #ffffff; border-radius: 4px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45); font-family: "Motiva Sans", Arial, sans-serif; font-size: 13px; max-width: calc(100vw - 24px); }
        .see_request_stopped_notice button { cursor: pointer; border: none; border-radius: 2px; padding: 5px 10px; background: rgba(0, 0, 0, 0.35); color: #ffffff; font-size: 12px; white-space: nowrap; }
    `);

    $(document).ready(() => {
        // Make sure the user is logged in, there's not much we can do otherwise.
        if (!isLoggedIn) {
            return;
        }

        if (currentPage == PAGE_INVENTORY) {
            initializeInventoryUI();
        }

        if (currentPage == PAGE_MARKET || currentPage == PAGE_MARKET_LISTING) {
            initializeMarketUI();
        }

        if (currentPage == PAGE_TRADEOFFER) {
            initializeTradeOfferUI();
        }
    });

    //#region Batch UI
    let requestStoppedNoticeShown = false;

    function showRequestStoppedNotice() {
        if (requestStoppedNoticeShown) {
            return;
        }
        requestStoppedNoticeShown = true;

        const notice = document.createElement('div');
        notice.id = 'see_request_stopped_notice';
        notice.className = 'see_request_stopped_notice';

        const text = document.createElement('span');
        text.textContent = '连续多次请求失败，自动操作已暂停。请刷新页面后重试。';

        const reloadButton = document.createElement('button');
        reloadButton.type = 'button';
        reloadButton.textContent = '刷新页面';
        reloadButton.addEventListener('click', () => window.location.reload());

        notice.appendChild(text);
        notice.appendChild(reloadButton);
        document.body.appendChild(notice);
    }

    function showSeeDialog(options) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'see_modal_overlay';

            const dialog = document.createElement('div');
            dialog.className = 'see_modal';
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');

            const title = document.createElement('div');
            title.className = 'see_modal_title';
            title.textContent = options.title || 'Steam 经济增强器';

            const message = document.createElement('div');
            message.className = 'see_modal_message';
            message.textContent = options.message || '';

            dialog.appendChild(title);
            dialog.appendChild(message);

            if (options.note) {
                const note = document.createElement('div');
                note.className = 'see_modal_note';
                note.textContent = options.note;
                dialog.appendChild(note);
            }

            const actions = document.createElement('div');
            actions.className = 'see_modal_actions';

            let cancelButton = null;
            if (options.cancelText !== null) {
                cancelButton = document.createElement('button');
                cancelButton.type = 'button';
                cancelButton.className = 'see_modal_button see_modal_button_secondary';
                cancelButton.textContent = options.cancelText || '取消';
                actions.appendChild(cancelButton);
            }

            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.className = `see_modal_button ${options.danger ? 'see_modal_button_danger' : 'see_modal_button_primary'}`;
            confirmButton.textContent = options.confirmText || '确定';
            actions.appendChild(confirmButton);
            dialog.appendChild(actions);
            overlay.appendChild(dialog);

            const close = (result) => {
                document.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(result);
            };
            const onKeyDown = (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    close(false);
                } else if (event.key === 'Enter' && (options.cancelText === null || document.activeElement === confirmButton)) {
                    event.preventDefault();
                    close(true);
                }
            };

            document.addEventListener('keydown', onKeyDown, true);
            overlay.addEventListener('mousedown', (event) => {
                if (event.target === overlay) {
                    close(false);
                }
            });
            confirmButton.addEventListener('click', () => close(true));
            if (cancelButton != null) {
                cancelButton.addEventListener('click', () => close(false));
                cancelButton.focus();
            } else {
                confirmButton.focus();
            }

            document.body.appendChild(overlay);
        });
    }

    function showSeeConfirmDialog(options) {
        return showSeeDialog({
            cancelText: '取消',
            confirmText: '继续',
            danger: true,
            ...options
        });
    }

    function showSeeMessageDialog(title, message) {
        return showSeeDialog({
            title,
            message,
            cancelText: null,
            confirmText: '知道了'
        });
    }

    // 重复物品自定义价格批量出售弹窗。
    // groups: [{ key, name, count }]；返回选中的 [{ key, priceBuyerCents }] 或 null（取消）。
    function showDuplicatePriceDialog(groups) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'see_modal_overlay';

            const dialog = document.createElement('div');
            dialog.className = 'see_modal see_modal_wide';
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');

            const title = document.createElement('div');
            title.className = 'see_modal_title';
            title.textContent = '自定义价出售重复物品';

            const description = document.createElement('div');
            description.className = 'see_modal_message';
            description.textContent = '勾选要出售的重复物品并填写自定义挂单价格（买家支付）。同类物品保留 1 件，其余作为重复项出售；自定义价格不套用自动定价与最低/最高价格设置。';

            const toolbar = document.createElement('div');
            toolbar.className = 'see_dup_toolbar';

            const selectAllButton = document.createElement('button');
            selectAllButton.type = 'button';
            selectAllButton.className = 'see_modal_button see_modal_button_secondary see_modal_button_small';
            selectAllButton.textContent = '全选';

            const bulkLabel = document.createElement('label');
            bulkLabel.className = 'see_dup_bulk_label';
            bulkLabel.textContent = '统一价格（买家支付）：';

            const bulkInput = document.createElement('input');
            bulkInput.type = 'number';
            bulkInput.min = '0';
            bulkInput.step = '0.01';
            bulkInput.placeholder = '例如 1.50';
            bulkInput.className = 'see_dup_bulk_price';
            bulkLabel.appendChild(bulkInput);

            const applyBulkButton = document.createElement('button');
            applyBulkButton.type = 'button';
            applyBulkButton.className = 'see_modal_button see_modal_button_secondary see_modal_button_small';
            applyBulkButton.textContent = '填入所选行';
            applyBulkButton.title = '把统一价格填入所有已勾选的物品';

            toolbar.appendChild(selectAllButton);
            toolbar.appendChild(bulkLabel);
            toolbar.appendChild(applyBulkButton);

            const table = document.createElement('div');
            table.className = 'see_dup_table';

            const header = document.createElement('div');
            header.className = 'see_dup_header';
            ['', '物品', '可售数量', '自定义挂单价格（买家支付）'].forEach((text) => {
                const cell = document.createElement('div');
                cell.textContent = text;
                header.appendChild(cell);
            });

            const rowsContainer = document.createElement('div');
            rowsContainer.className = 'see_dup_rows';

            const hint = document.createElement('div');
            hint.className = 'see_dup_hint';
            hint.setAttribute('aria-live', 'polite');

            const summary = document.createElement('div');
            summary.className = 'see_dup_summary';
            summary.setAttribute('aria-live', 'polite');

            const actions = document.createElement('div');
            actions.className = 'see_dup_actions';

            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.className = 'see_modal_button see_modal_button_secondary';
            cancelButton.textContent = '取消';

            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.className = 'see_modal_button see_modal_button_danger';
            confirmButton.textContent = '开始出售所选';

            actions.appendChild(cancelButton);
            actions.appendChild(confirmButton);

            const parsePriceCents = (input) => {
                const value = parseFloat(input.value);
                if (!Number.isFinite(value) || value <= 0) {
                    return null;
                }
                const cents = Math.round(value * 100);
                return cents > 0 ? cents : null;
            };

            const rows = groups.map((group) => {
                const row = document.createElement('div');
                row.className = 'see_dup_row';

                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.className = 'see_dup_check';
                checkbox.setAttribute('aria-label', `选择 ${group.name}`);

                const name = document.createElement('div');
                name.className = 'see_dup_name';
                name.textContent = group.name;
                name.title = group.name;

                const count = document.createElement('div');
                count.className = 'see_dup_count';
                count.textContent = `${group.count} 件`;

                const priceInput = document.createElement('input');
                priceInput.type = 'number';
                priceInput.min = '0';
                priceInput.step = '0.01';
                priceInput.placeholder = '买家支付价';
                priceInput.className = 'see_dup_price';
                priceInput.setAttribute('aria-label', `${group.name} 的自定义价格`);

                row.appendChild(checkbox);
                row.appendChild(name);
                row.appendChild(count);
                row.appendChild(priceInput);
                rowsContainer.appendChild(row);

                return { group, checkbox, priceInput };
            });

            table.appendChild(header);
            table.appendChild(rowsContainer);

            const footer = document.createElement('div');
            footer.className = 'see_dup_footer';
            footer.appendChild(summary);

            dialog.appendChild(title);
            dialog.appendChild(description);
            dialog.appendChild(toolbar);
            dialog.appendChild(table);
            dialog.appendChild(footer);
            dialog.appendChild(hint);
            dialog.appendChild(actions);
            overlay.appendChild(dialog);

            const getCheckedRows = () => rows.filter((row) => row.checkbox.checked);

            const updateSelectAllLabel = () => {
                const allChecked = rows.length > 0 && rows.every((row) => row.checkbox.checked);
                selectAllButton.textContent = allChecked ? '取消全选' : '全选';
            };

            const updateSummary = () => {
                const checkedRows = getCheckedRows();
                let totalCount = 0;
                let totalBuyerCents = 0;
                let missingPriceCount = 0;

                checkedRows.forEach((row) => {
                    totalCount += row.group.count;
                    const cents = parsePriceCents(row.priceInput);
                    if (cents == null) {
                        missingPriceCount++;
                    } else {
                        totalBuyerCents += cents * row.group.count;
                    }
                });

                let summaryText = `已选 ${checkedRows.length} 类，共 ${totalCount} 件，买家支付合计约 ${formatPrice(totalBuyerCents)}`;
                if (missingPriceCount > 0) {
                    summaryText += `（${missingPriceCount} 类待填写价格）`;
                }
                summary.textContent = summaryText;
                updateSelectAllLabel();
            };

            selectAllButton.addEventListener('click', () => {
                const allChecked = rows.length > 0 && rows.every((row) => row.checkbox.checked);
                rows.forEach((row) => {
                    row.checkbox.checked = !allChecked;
                });
                hint.textContent = '';
                updateSummary();
            });

            applyBulkButton.addEventListener('click', () => {
                const checkedRows = getCheckedRows();
                if (checkedRows.length == 0) {
                    hint.textContent = '请先勾选需要应用统一价格的物品。';
                    return;
                }

                const bulkCents = parsePriceCents(bulkInput);
                if (bulkCents == null) {
                    hint.textContent = '请输入大于 0 的统一价格（买家支付）。';
                    return;
                }

                const bulkValue = (bulkCents / 100).toFixed(2);
                checkedRows.forEach((row) => {
                    row.priceInput.value = bulkValue;
                    row.priceInput.classList.remove('see_dup_price_invalid');
                    row.priceInput.removeAttribute('title');
                });
                hint.textContent = `已将 ${bulkValue} 应用到已勾选的 ${checkedRows.length} 类物品。`;
                updateSummary();
            });

            rows.forEach((row) => {
                row.checkbox.addEventListener('change', () => {
                    hint.textContent = '';
                    updateSummary();
                });
                row.priceInput.addEventListener('input', () => {
                    row.priceInput.classList.remove('see_dup_price_invalid');
                    row.priceInput.removeAttribute('title');
                    updateSummary();
                });
            });

            const close = (result) => {
                document.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(result);
            };

            const onKeyDown = (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    close(null);
                }
            };

            overlay.addEventListener('mousedown', (event) => {
                if (event.target === overlay) {
                    close(null);
                }
            });
            cancelButton.addEventListener('click', () => close(null));
            confirmButton.addEventListener('click', () => {
                const checkedRows = getCheckedRows();
                if (checkedRows.length == 0) {
                    hint.textContent = '请先勾选至少一类重复物品。';
                    return;
                }

                const invalidRows = [];
                const selections = [];
                let firstErrorMessage = '';
                checkedRows.forEach((row) => {
                    const cents = parsePriceCents(row.priceInput);
                    if (cents == null) {
                        row.priceInput.classList.add('see_dup_price_invalid');
                        invalidRows.push(row);
                        if (!firstErrorMessage) {
                            firstErrorMessage = '请为所有已勾选物品填写大于 0 的自定义价格（买家支付）。';
                        }
                        return;
                    }

                    const priceError = typeof row.group.getPriceError === 'function'
                        ? row.group.getPriceError(cents)
                        : null;
                    if (priceError) {
                        row.priceInput.classList.add('see_dup_price_invalid');
                        row.priceInput.title = priceError;
                        invalidRows.push(row);
                        if (!firstErrorMessage) {
                            firstErrorMessage = priceError;
                        }
                        return;
                    }

                    selections.push({ key: row.group.key, priceBuyerCents: cents });
                });

                if (invalidRows.length > 0) {
                    hint.textContent = firstErrorMessage;
                    invalidRows[0].priceInput.focus();
                    return;
                }

                close(selections);
            });

            document.addEventListener('keydown', onKeyDown, true);
            document.body.appendChild(overlay);
            updateSummary();
            if (rows.length > 0) {
                rows[0].checkbox.focus();
            }
        });
    }

    function getSteamGameName(appid) {
        const knownGames = {
            730: 'Counter-Strike 2',
            753: 'Steam 社区物品',
            570: 'Dota 2',
            440: 'Team Fortress 2',
            620: 'Portal 2',
            4000: 'Garry\'s Mod',
            578080: 'PUBG: BATTLEGROUNDS',
            252490: 'Rust',
            304930: 'Unturned'
        };
        const id = Number(appid);
        if (knownGames[id]) {
            return knownGames[id];
        }
        if (appid != null && appid !== '') {
            return `AppID ${appid}`;
        }
        return 'Steam 市场';
    }

    // 读取新版市场（2026-11 改版后）的当前有效出售挂单。
    // GET /market/actions?q=QueryMyListings&qp=[start,50,{category:'active',bGetAllData:true}]
    // 请求头 x-valve-request-type: queryAction；返回 { data: { eResult, cTotal, rgItems } }。
    function fetchAllMarketListingsForCancel() {
        return new Promise((resolve, reject) => {
            const allListings = [];
            const seenIds = new Set();
            const pageSize = 50;
            const maxPages = 40; // 最多读取 2000 条挂单，防止异常分页导致无限请求
            let start = 0;
            let pageCount = 0;
            let total = null;
            let truncated = false;
            let incomplete = false;

            const fetchPage = () => {
                const qp = JSON.stringify([start, pageSize, { category: 'active', bGetAllData: true }]);
                const url = `${window.location.origin}/market/actions?q=QueryMyListings&qp=${encodeURIComponent(qp)}`;

                request(
                    url,
                    {
                        method: 'GET',
                        headers: {
                            'x-valve-request-type': 'queryAction'
                        },
                        responseType: 'json'
                    },
                    (error, response) => {
                        if (error) {
                            if (pageCount > 0 && allListings.length > 0) {
                                incomplete = true;
                                resolve({ listings: allListings, truncated, incomplete });
                            } else {
                                reject(error);
                            }
                            return;
                        }

                        const payload = response && typeof response === 'object' && response.data != null
                            ? response.data
                            : response;
                        const resultCode = payload ? Number(payload.eResult) : NaN;
                        const rgItems = payload && Array.isArray(payload.rgItems)
                            ? payload.rgItems
                            : (payload && Array.isArray(payload.rgListings) ? payload.rgListings : null);

                        if (resultCode === 8 && pageCount > 0 && allListings.length > 0) {
                            // 翻页到达末尾（eResult=8）：保留已读取的挂单并标记不完整。
                            incomplete = true;
                            resolve({ listings: allListings, truncated, incomplete });
                            return;
                        }
                        if (!payload || resultCode !== 1 || rgItems == null) {
                            const codeText = payload && payload.eResult != null ? `（eResult=${payload.eResult}）` : '';
                            reject(new Error(`挂单接口返回异常${codeText}`));
                            return;
                        }

                        const rawTotal = payload.cTotal != null ? payload.cTotal : payload.cTotalListings;
                        total = Number(rawTotal);
                        if (!Number.isFinite(total) || total < 0) {
                            total = 0;
                        }

                        rgItems.forEach((entry) => {
                            if (entry == null) {
                                return;
                            }

                            const listing = entry.listing || {};
                            const listingid = listing.listingid;
                            if (listingid == null || seenIds.has(String(listingid))) {
                                return;
                            }

                            const description = entry.description || listing.description || (entry.asset && entry.asset.description) || {};
                            const itemName = String(
                                description.market_name ||
                                description.name ||
                                description.market_hash_name ||
                                listing.market_name ||
                                '未知物品'
                            ).trim() || '未知物品';
                            const appid = description.appid != null
                                ? description.appid
                                : (listing.asset && listing.asset.appid);
                            const gameName = description.game_name || description.gameName || description.app_name || description.appName || getSteamGameName(appid);
                            const key = description.market_hash_name
                                ? `${appid != null ? appid : ''}|${description.market_hash_name}`
                                : `${appid != null ? appid : ''}|${itemName}`;

                            seenIds.add(String(listingid));
                            allListings.push({ listingid: String(listingid), name: itemName, gameName, key });
                        });

                        pageCount++;
                        const pageRows = rgItems.length;
                        if (allListings.length >= total || pageRows < pageSize) {
                            if (allListings.length < total) {
                                incomplete = true;
                            }
                            resolve({ listings: allListings, truncated, incomplete });
                            return;
                        }
                        if (pageCount >= maxPages) {
                            truncated = true;
                            resolve({ listings: allListings, truncated, incomplete });
                            return;
                        }

                        start += pageSize;
                        fetchPage();
                    }
                );
            };

            fetchPage();
        });
    }

    // 一键撤销挂单选择弹窗：支持「单件商品」单选与「多种商品」多选。
    function showCancelListingsDialog() {
        return new Promise((resolve) => {
            let settled = false;
            let mode = 'single';
            const rows = [];

            const overlay = document.createElement('div');
            overlay.className = 'see_modal_overlay';

            const dialog = document.createElement('div');
            dialog.className = 'see_modal see_modal_wide';
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');

            const title = document.createElement('div');
            title.className = 'see_modal_title';
            title.textContent = '一键撤销市场挂单';

            const description = document.createElement('div');
            description.className = 'see_modal_message';
            description.textContent = '选择要撤销的出售挂单范围：可只处理单件商品，也可同时选择多种商品。撤销后挂单会立即下架、物品退回库存，操作不可撤销；仅处理出售挂单，不包含求购单。';

            const loading = document.createElement('div');
            loading.className = 'see_cancel_loading';
            loading.textContent = '正在读取当前市场挂单，请稍候…';

            const modeBar = document.createElement('div');
            modeBar.className = 'see_cancel_toolbar';
            modeBar.hidden = true;

            const singleLabel = document.createElement('label');
            singleLabel.className = 'see_cancel_mode_label';
            const singleRadio = document.createElement('input');
            singleRadio.type = 'radio';
            singleRadio.name = 'see_cancel_mode';
            singleRadio.value = 'single';
            singleRadio.checked = true;
            singleLabel.appendChild(singleRadio);
            singleLabel.appendChild(document.createTextNode('单件商品'));

            const multiLabel = document.createElement('label');
            multiLabel.className = 'see_cancel_mode_label';
            const multiRadio = document.createElement('input');
            multiRadio.type = 'radio';
            multiRadio.name = 'see_cancel_mode';
            multiRadio.value = 'multi';
            multiLabel.appendChild(multiRadio);
            multiLabel.appendChild(document.createTextNode('多种商品'));

            const selectAllButton = document.createElement('button');
            selectAllButton.type = 'button';
            selectAllButton.className = 'see_modal_button see_modal_button_secondary see_modal_button_small';
            selectAllButton.textContent = '全选';
            selectAllButton.hidden = true;

            const searchInput = document.createElement('input');
            searchInput.type = 'search';
            searchInput.placeholder = '搜索物品名或游戏名…';
            searchInput.className = 'see_cancel_search';
            searchInput.setAttribute('aria-label', '搜索市场挂单物品');

            modeBar.appendChild(singleLabel);
            modeBar.appendChild(multiLabel);
            modeBar.appendChild(selectAllButton);
            modeBar.appendChild(searchInput);

            const table = document.createElement('div');
            table.className = 'see_dup_table';
            table.hidden = true;

            const header = document.createElement('div');
            header.className = 'see_dup_header see_cancel_header';
            ['', '商品', '挂单数'].forEach((text) => {
                const cell = document.createElement('div');
                cell.textContent = text;
                header.appendChild(cell);
            });

            const rowsContainer = document.createElement('div');
            rowsContainer.className = 'see_dup_rows';
            table.appendChild(header);
            table.appendChild(rowsContainer);

            const footer = document.createElement('div');
            footer.className = 'see_dup_footer';

            const summary = document.createElement('div');
            summary.className = 'see_dup_summary';
            summary.setAttribute('aria-live', 'polite');
            footer.appendChild(summary);

            const hint = document.createElement('div');
            hint.className = 'see_dup_hint';
            hint.setAttribute('aria-live', 'polite');

            const actions = document.createElement('div');
            actions.className = 'see_dup_actions';

            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.className = 'see_modal_button see_modal_button_secondary';
            cancelButton.textContent = '取消';

            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.className = 'see_modal_button see_modal_button_danger';
            confirmButton.textContent = '撤销所选挂单';
            confirmButton.disabled = true;

            actions.appendChild(cancelButton);
            actions.appendChild(confirmButton);

            dialog.appendChild(title);
            dialog.appendChild(description);
            dialog.appendChild(loading);
            dialog.appendChild(modeBar);
            dialog.appendChild(table);
            dialog.appendChild(footer);
            dialog.appendChild(hint);
            dialog.appendChild(actions);
            overlay.appendChild(dialog);

            const close = (result) => {
                if (settled) {
                    return;
                }
                settled = true;
                document.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(result);
            };

            const onKeyDown = (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    close(null);
                }
            };

            const getVisibleRows = () => rows.filter((row) => row.rowEl.style.display !== 'none');

            const updateSummary = () => {
                const checkedRows = rows.filter((row) => row.checkbox.checked);
                let listingCount = 0;
                checkedRows.forEach((row) => {
                    listingCount += row.group.listings.length;
                });

                summary.textContent = `已选 ${checkedRows.length} 种商品，共 ${listingCount} 个挂单`;
                const visibleRows = getVisibleRows();
                const allVisibleChecked = visibleRows.length > 0 && visibleRows.every((row) => row.checkbox.checked);
                selectAllButton.textContent = allVisibleChecked ? '取消全选' : '全选';
                confirmButton.disabled = checkedRows.length === 0;
            };

            const applyMode = (newMode) => {
                mode = newMode;
                const checkedRows = rows.filter((row) => row.checkbox.checked);

                rows.forEach((row) => {
                    row.checkbox.type = mode === 'single' ? 'radio' : 'checkbox';
                    if (mode === 'single') {
                        row.checkbox.name = 'see_cancel_item';
                    } else {
                        row.checkbox.removeAttribute('name');
                    }
                    row.checkbox.checked = false;
                });

                if (mode === 'single') {
                    if (checkedRows.length > 0) {
                        checkedRows[0].checkbox.checked = true;
                    }
                    selectAllButton.hidden = true;
                } else {
                    checkedRows.forEach((row) => {
                        row.checkbox.checked = true;
                    });
                    selectAllButton.hidden = false;
                }

                hint.textContent = '';
                updateSummary();
            };

            singleRadio.addEventListener('change', () => {
                if (singleRadio.checked) {
                    applyMode('single');
                }
            });
            multiRadio.addEventListener('change', () => {
                if (multiRadio.checked) {
                    applyMode('multi');
                }
            });

            selectAllButton.addEventListener('click', () => {
                const visibleRows = getVisibleRows();
                const allChecked = visibleRows.length > 0 && visibleRows.every((row) => row.checkbox.checked);
                visibleRows.forEach((row) => {
                    row.checkbox.checked = !allChecked;
                });
                hint.textContent = '';
                updateSummary();
            });

            searchInput.addEventListener('input', () => {
                const keyword = searchInput.value.trim().toLowerCase();
                rows.forEach((row) => {
                    row.rowEl.style.display = !keyword || row.searchText.includes(keyword) ? '' : 'none';
                });
                updateSummary();
            });

            cancelButton.addEventListener('click', () => close(null));
            overlay.addEventListener('mousedown', (event) => {
                if (event.target === overlay) {
                    close(null);
                }
            });
            confirmButton.addEventListener('click', () => {
                const checkedRows = rows.filter((row) => row.checkbox.checked);
                if (checkedRows.length === 0) {
                    hint.textContent = '请先选择要撤销的单件商品或多种商品。';
                    return;
                }

                const listingIds = [];
                checkedRows.forEach((row) => {
                    row.group.listings.forEach((listing) => {
                        if (!listingIds.includes(listing.listingid)) {
                            listingIds.push(listing.listingid);
                        }
                    });
                });

                if (listingIds.length === 0) {
                    hint.textContent = '所选商品没有可撤销的挂单。';
                    return;
                }

                close({ listingIds });
            });

            document.addEventListener('keydown', onKeyDown, true);
            document.body.appendChild(overlay);

            fetchAllMarketListingsForCancel().then((result) => {
                if (settled) {
                    return;
                }

                loading.remove();

                if (!result.listings.length) {
                    const empty = document.createElement('div');
                    empty.className = 'see_cancel_loading';
                    empty.textContent = '当前没有可撤销的出售挂单（仅查询出售挂单，不包含求购单）。';
                    dialog.insertBefore(empty, footer);
                    cancelButton.textContent = '关闭';
                    confirmButton.disabled = true;
                    return;
                }

                if (result.truncated) {
                    description.textContent += '（挂单数量较多，仅读取了前 2000 个）';
                } else if (result.incomplete) {
                    description.textContent += '（读取中途未完整结束，仅显示已读取的挂单）';
                }

                const groupMap = new Map();
                result.listings.forEach((listing) => {
                    if (!groupMap.has(listing.key)) {
                        groupMap.set(listing.key, {
                            key: listing.key,
                            name: listing.name,
                            gameName: listing.gameName,
                            listings: []
                        });
                    }
                    groupMap.get(listing.key).listings.push(listing);
                });

                const groups = Array.from(groupMap.values()).sort((a, b) => {
                    return a.name.localeCompare(b.name, 'zh-Hans-CN') ||
                        a.gameName.localeCompare(b.gameName, 'zh-Hans-CN');
                });

                groups.forEach((group) => {
                    const rowEl = document.createElement('div');
                    rowEl.className = 'see_dup_row see_cancel_row';

                    const checkbox = document.createElement('input');
                    checkbox.type = 'radio';
                    checkbox.name = 'see_cancel_item';
                    checkbox.className = 'see_dup_check see_cancel_check';
                    checkbox.setAttribute('aria-label', `选择 ${group.name}`);

                    const itemWrap = document.createElement('div');
                    itemWrap.className = 'see_cancel_item';

                    const nameEl = document.createElement('div');
                    nameEl.className = 'see_dup_name';
                    nameEl.textContent = group.name;
                    nameEl.title = group.name;

                    const gameEl = document.createElement('div');
                    gameEl.className = 'see_dup_game_name';
                    gameEl.textContent = group.gameName || 'Steam 市场';
                    gameEl.title = gameEl.textContent;

                    itemWrap.appendChild(nameEl);
                    itemWrap.appendChild(gameEl);

                    const countEl = document.createElement('div');
                    countEl.className = 'see_dup_count';
                    countEl.textContent = `${group.listings.length} 个挂单`;

                    rowEl.appendChild(checkbox);
                    rowEl.appendChild(itemWrap);
                    rowEl.appendChild(countEl);
                    rowsContainer.appendChild(rowEl);

                    const row = {
                        group,
                        rowEl,
                        checkbox,
                        searchText: `${group.name} ${group.gameName || ''}`.toLowerCase()
                    };
                    rows.push(row);

                    checkbox.addEventListener('change', () => {
                        hint.textContent = '';
                        updateSummary();
                    });
                });

                modeBar.hidden = false;
                table.hidden = false;
                updateSummary();
            }).catch((error) => {
                if (settled) {
                    return;
                }
                loading.remove();
                const errorEl = document.createElement('div');
                errorEl.className = 'see_cancel_loading';
                errorEl.textContent = `读取市场挂单失败：${error && error.message ? error.message : '未知错误'}。请确认已登录后重试。`;
                dialog.insertBefore(errorEl, footer);
                cancelButton.textContent = '关闭';
                confirmButton.disabled = true;
            });

            document.body.appendChild(overlay);
        });
    }

    // 撤销单条挂单：优先使用新版 CancelSellListing 接口，仅在接口路径不存在（404/405）时回退旧接口。
    function cancelSingleMarketListing(listingid, callback) {
        request(
            `${window.location.origin}/market/actions`,
            {
                method: 'POST',
                headers: {
                    'x-valve-request-type': 'mutationAction'
                },
                contentType: 'application/json; charset=utf-8',
                processData: false,
                data: JSON.stringify({
                    m: 'CancelSellListing',
                    mp: [String(listingid)]
                }),
                responseType: 'json'
            },
            (error, response) => {
                if (error) {
                    if (error.statusCode === 404 || error.statusCode === 405) {
                        market.removeListing(listingid, false, legacyError => callback(!legacyError));
                        return;
                    }
                    callback(false);
                    return;
                }

                const result = response != null && typeof response === 'object' && 'data' in response
                    ? response.data
                    : response;
                callback(Number(result) === 1);
            }
        );
    }

    function cancelMarketListings(listingIds) {
        if (!listingIds || listingIds.length === 0 || isBatchBusy()) {
            return;
        }

        beginBatch('cancelListings', '撤销市场挂单', listingIds.length);
        let index = 0;

        const runNext = () => {
            if (batchState.stopped || request.stopped) {
                finishBatch(true);
                return;
            }

            if (index >= listingIds.length) {
                finishBatch(false);
                return;
            }

            const listingid = listingIds[index++];
            cancelSingleMarketListing(listingid, (success) => {
                if (success) {
                    recordBatchResult('success');
                    marketListingRemovedCallbacks.forEach((callback) => {
                        try {
                            callback(listingid);
                        } catch (e) {
                            logConsole(`Failed to update market DOM for listing ${listingid}: ${e}`);
                        }
                    });
                } else {
                    recordBatchResult('failed');
                }
                runNext();
            });
        };

        runNext();
    }

    function openCancelMarketListingsDialog() {
        if (isBatchBusy()) {
            return;
        }

        showCancelListingsDialog().then((selection) => {
            if (selection == null || selection.listingIds.length === 0) {
                return;
            }
            cancelMarketListings(selection.listingIds);
        });
    }

    function getBatchBar() {
        let bar = document.getElementById('see_batch_bar');
        if (bar != null) {
            return bar;
        }

        bar = document.createElement('div');
        bar.id = 'see_batch_bar';
        bar.className = 'see_batch_bar';
        bar.hidden = true;
        bar.innerHTML = '<div class="see_batch_bar_text" id="see_batch_bar_text"></div>' +
            '<button type="button" class="see_batch_button see_batch_stop" id="see_batch_stop">停止当前任务</button>' +
            '<button type="button" class="see_batch_button see_batch_close" id="see_batch_close" hidden>关闭</button>';
        document.body.appendChild(bar);

        bar.querySelector('#see_batch_stop').addEventListener('click', stopCurrentBatch);
        bar.querySelector('#see_batch_close').addEventListener('click', () => {
            if (!batchState.active) {
                bar.hidden = true;
            }
        });

        return bar;
    }

    function beginBatch(kind, label, total) {
        batchState.active = true;
        batchState.stopped = false;
        batchState.kind = kind;
        batchState.label = label;
        batchState.total = total;
        batchState.succeeded = 0;
        batchState.failed = 0;
        batchState.skipped = 0;
        batchState.waiting = 0;
        batchState.startedAt = Date.now();

        const bar = getBatchBar();
        bar.hidden = false;
        bar.classList.remove('see_batch_done', 'see_batch_stopped');
        const stopButton = bar.querySelector('#see_batch_stop');
        const closeButton = bar.querySelector('#see_batch_close');
        if (stopButton != null) {
            stopButton.hidden = false;
        }
        if (closeButton != null) {
            closeButton.hidden = true;
        }
        updateBatchBar();
    }

    function updateBatchBar() {
        if (!batchState.active) {
            return;
        }

        const bar = getBatchBar();
        const text = bar.querySelector('#see_batch_bar_text');
        if (text == null) {
            return;
        }

        const processed = Math.min(batchState.total, batchState.succeeded + batchState.failed + batchState.skipped);
        const stoppedSuffix = batchState.stopped ? '（正在停止…）' : '';
        text.textContent = `${batchState.label}：已处理 ${processed}/${batchState.total} 件，成功 ${batchState.succeeded}，失败 ${batchState.failed}，跳过 ${batchState.skipped}${stoppedSuffix}`;
    }

    function recordBatchResult(result) {
        if (!batchState.active) {
            return;
        }

        if (result === 'success') {
            batchState.succeeded++;
        } else if (result === 'failed') {
            batchState.failed++;
        } else if (result === 'skipped') {
            batchState.skipped++;
        }
        updateBatchBar();
    }

    function finishBatch(stopped) {
        if (!batchState.active) {
            return;
        }

        batchState.active = false;
        batchState.stopped = false;

        const skipped = Math.max(0, batchState.total - batchState.succeeded - batchState.failed);
        const seconds = Math.max(0, (Date.now() - batchState.startedAt) / 1000);
        const summary = `${batchState.label}${stopped ? '已停止' : '已完成'}：成功 ${batchState.succeeded} 件，失败 ${batchState.failed} 件，跳过 ${skipped} 件，共 ${batchState.total} 件，用时 ${seconds.toFixed(1)} 秒。`;

        const bar = getBatchBar();
        bar.hidden = false;
        bar.classList.toggle('see_batch_done', !stopped);
        bar.classList.toggle('see_batch_stopped', stopped);
        const text = bar.querySelector('#see_batch_bar_text');
        if (text != null) {
            text.textContent = summary;
        }
        const stopButton = bar.querySelector('#see_batch_stop');
        const closeButton = bar.querySelector('#see_batch_close');
        if (stopButton != null) {
            stopButton.hidden = true;
        }
        if (closeButton != null) {
            closeButton.hidden = false;
        }

        if (currentPage == PAGE_INVENTORY) {
            logDOM(summary);
        }
    }

    function isQueueIdle(queue) {
        return queue.length() === 0 && (typeof queue.running !== 'function' || queue.running() === 0);
    }

    function finishBatchIfActive() {
        if (batchState.active && batchState.waiting === 0) {
            finishBatch(batchState.stopped);
        }
    }

    function scheduleBatchTimeout(callback, delay) {
        const entry = { id: null, callback };
        const effectiveDelay = batchState.stopped ? 0 : delay;
        entry.id = setTimeout(() => {
            batchRetryTimers.delete(entry);
            callback();
        }, effectiveDelay);
        batchRetryTimers.add(entry);
    }

    function stopCurrentBatch() {
        if (!batchState.active || batchState.stopped) {
            return;
        }

        batchState.stopped = true;
        batchStopHandlers.forEach((handler) => {
            try {
                handler();
            } catch (e) {
                logConsole(`Failed to run batch stop handler: ${e}`);
            }
        });
        const pendingRetryTimers = Array.from(batchRetryTimers);
        batchRetryTimers.clear();
        pendingRetryTimers.forEach((entry) => {
            clearTimeout(entry.id);
            entry.callback();
        });

        const bar = getBatchBar();
        bar.classList.add('see_batch_stopped');
        updateBatchBar();
    }

    function isBatchBusy() {
        if (!batchState.active) {
            return false;
        }

        showSeeMessageDialog('任务进行中', '已有批量任务正在进行，请等待完成，或点击右下角任务栏中的“停止当前任务”。');
        return true;
    }
    //#endregion

    function injectCss(css) {
        const head = document.getElementsByTagName('head')[0];
        if (!head) {
            return;
        }
        const style = document.createElement('style');
        style.type = 'text/css';
        style.innerHTML = css;
        head.appendChild(style);
    }

    function renderSpinner(text) {
        const { container, spinnerid } = getSpinnerContext();
        if (container == null || spinnerid == null) {
            return;
        }

        text = (text || '').trim();
        removeSpinner();

        container.append(`
            <div id="${spinnerid}">
                <div class="spinner">
                    <div class="rect1"></div>
                    <div class="rect2"></div>
                    <div class="rect3"></div>
                    <div class="rect4"></div>
                    <div class="rect5"></div>
                </div>
                ${text ? `<div style="text-align:center">${text}</div>` : ''}
            </div>`);
    }

    function removeSpinner() {
        const { container, spinnerid } = getSpinnerContext();
        if (container == null || spinnerid == null) {
            return;
        }

        $(`#${spinnerid}`, container).remove();
    }

    function getSpinnerContext() {
        let container = null;
        let spinnerid = null;

        switch (currentPage) {
            case PAGE_MARKET:
                container = $('.my_market_header').eq(0);
                spinnerid = 'market_listings_spinner';
                break;
            case PAGE_INVENTORY:
                container = $('#inventory_sell_buttons');
                spinnerid = 'inventory_items_spinner';
                break;
            default:
                break;
        }

        container = container && container.length > 0 ? container : null;
        return { container, spinnerid };
    }

    $.fn.delayedEach = function (timeout, callback, continuous) {
        const $els = this;
        const iterator = function (index) {
            if (index >= $els.length) {
                if (!continuous) {
                    return;
                }
                index = 0;
            }

            const cur = $els[index];
            callback.call(cur, index, cur);

            setTimeout(() => {
                iterator(++index);
            }, timeout);
        };

        iterator(0);
    };
    //#endregion
}(jQuery, async));
