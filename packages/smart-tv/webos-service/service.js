'use strict';

// webos-service is supplied by the TV runtime and is never bundled.
const Service = require('webos-service');
const { register } = require('./transport');
const { name } = require('./package.json');
register(new Service(name), name.slice(0, -'.service'.length));
