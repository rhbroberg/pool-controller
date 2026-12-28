'use strict';


/**
 *
 * lightId String 
 * returns LightingZoneStatus
 **/
export function getLightingState(_lightId: any) {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = {
            'level': 0,
            'lastUpdate': '2000-01-23T04:56:07.000+00:00',
            'name': 'name',
            'id': 'id'
        };
        if (Object.keys(examples).length > 0) {
            resolve(examples[Object.keys(examples)[0]]);
        } else {
            resolve(undefined);
        }
    });
};


/**
 *
 * returns List
 **/
export function getLights() {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = ['', ''];
        if (Object.keys(examples).length > 0) {
            resolve(examples[Object.keys(examples)[0]]);
        } else {
            resolve(undefined);
        }
    });
};


/**
 *
 * lightId String 
 * state String 
 * returns LightingZoneStatus
 **/
export function setLightingState(_lightId: any, _state: any) {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = {
            'level': 0,
            'lastUpdate': '2000-01-23T04:56:07.000+00:00',
            'name': 'name',
            'id': 'id'
        };
        if (Object.keys(examples).length > 0) {
            resolve(examples[Object.keys(examples)[0]]);
        } else {
            resolve(undefined);
        }
    });
};
