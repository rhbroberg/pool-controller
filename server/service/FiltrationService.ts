'use strict';

import '../config/config';


/**
 * returns all filtration devices
 *
 * returns List
 **/
export function getFiltrationDevices() {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = ['pool', 'spa'];
        if (Object.keys(examples).length > 0) {
            resolve(examples[Object.keys(examples)[0]]);
        } else {
            resolve(undefined);
        }
    });
};


/**
 *
 * pumpId String 
 * returns ApiResponse
 **/
export function getFiltrationState(_pumpId: any) {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = {
            'code': 0,
            'message': 'everything is ok'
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
 * pumpId String 
 * state String 
 * returns ApiResponse
 **/
export function setFiltrationState(_pumpId: any, _state: any) {
    return new Promise<any>(function(resolve) {
        var examples: any = {};
        examples['application/json'] = {
            'code': 0,
            'message': 'everything is ok'
        };
        if (Object.keys(examples).length > 0) {
            resolve(examples[Object.keys(examples)[0]]);
        } else {
            resolve(undefined);
        }
    });
};
