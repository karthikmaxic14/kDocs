package com.karthikdocs.generation;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Turns on @Scheduled, for removing finished generation runs and their files. */
@Configuration
@EnableScheduling
public class GenerationConfig {}
